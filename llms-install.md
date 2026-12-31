# Installing the Streamflow MCP server

Streamflow's MCP server is a remote Streamable HTTP endpoint. There is nothing to download, build or configure beyond the URL.

- **URL:** `https://mcp.streamflow.finance/mcp`
- **Transport:** Streamable HTTP
- **Auth:** none (public data; the server holds no keys)
- **Environment variables:** none
- **Server name for `mcpServers`:** `streamflow`
- **Pre-release / fallback:** `https://staging-mcp.streamflow.finance/mcp` — the staging deployment. New features land there first; use it when production is unavailable.

## `mcp.json`

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "streamflow": {
      "type": "streamable-http",
      "url": "https://mcp.streamflow.finance/mcp"
    }
  }
}
```

Claude Desktop / Claude Code format (`type: "http"` instead of `streamable-http`):

```json
{
  "mcpServers": {
    "streamflow": { "type": "http", "url": "https://mcp.streamflow.finance/mcp" }
  }
}
```

CLI: `claude mcp add --transport http streamflow https://mcp.streamflow.finance/mcp`.

Gemini CLI extension format (`gemini-extension.json`, `httpUrl` for Streamable
HTTP). The committed one is at the repository root, so
`gemini extensions install https://github.com/streamflow-finance/ai` works too:

```json
{
  "name": "streamflow",
  "mcpServers": {
    "streamflow": { "httpUrl": "https://mcp.streamflow.finance/mcp" }
  }
}
```

## What the user can ask for

1. **Look up a token** — "What is the mint address of USDC on Solana?" → `resolve_token` (`query`, optional `owner` wallet, `cluster`, `limit`). Returns mint candidates; the user picks one.
2. **Create a lock link** — "Create a Streamflow link to lock 100 USDC from `<sender>` to `<recipient>` until 2027-06-01" → `create_lock_link` (`token` mint, `amount` as a decimal string, `unlockDate` ISO 8601, optional `sender`, `recipient`, `cluster`, `canBeListedForTrading`). Returns an `app.streamflow.finance` URL; the user reviews and signs there.
3. **Build an unsigned lock transaction** — same inputs plus required `sender` → `build_lock_transaction`. Returns a base64 unsigned Solana transaction, the lock id and a `signUrl`. The user signs with their own wallet; the server never signs or sends.

Rules the agent must keep: never ask for a private key or secret; never claim a lock was created until the user has signed; `unlockDate` must be in the future; only Solana `mainnet`/`devnet` are supported; a lock cannot be cancelled.

## Verify after installing

Call `tools/list` — expect exactly `resolve_token`, `create_lock_link`, `build_lock_transaction`, `send_feedback`. Then run `resolve_token` with `{"query": "USDC"}` and expect a `candidates` array.
