import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const problems: string[] = [];

function display(path: string): string {
  return relative(workspaceRoot, path).split("\\").join("/");
}

function readTree(root: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();

  function visit(dir: string, prefix: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, name);
      } else if (entry.isFile()) {
        files.set(name, readFileSync(full));
      } else {
        problems.push(`${display(full)} is not a regular file`);
      }
    }
  }

  visit(root, "");
  return files;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    problems.push(`${display(path)} is missing`);
    return null;
  }
}

function readJson(path: string): any {
  const text = readText(path);
  if (text === null) return null;

  try {
    return JSON.parse(text);
  } catch {
    problems.push(`${display(path)} is not valid JSON`);
    return null;
  }
}

const sourceSkills = readTree(join(workspaceRoot, "skills"));

const pluginRoots = [
  {
    path: join(workspaceRoot, "providers", "claude", "plugin"),
    allowed: new Set([".claude-plugin/plugin.json", ".mcp.json"]),
  },
  {
    path: join(workspaceRoot, "providers", "agent-plugins", "plugin"),
    allowed: new Set(["plugin.json", "mcp.json"]),
  },
];

for (const plugin of pluginRoots) {
  const pluginPath = display(plugin.path);
  const files = readTree(plugin.path);

  for (const path of files.keys()) {
    if (!plugin.allowed.has(path) && !path.startsWith("skills/")) {
      problems.push(`${pluginPath}/${path} is not an allowed plugin file`);
    }
  }

  for (const [path, bytes] of sourceSkills) {
    const copy = files.get(`skills/${path}`);
    if (!copy) {
      problems.push(`${pluginPath}/skills/${path} is missing`);
    } else if (!copy.equals(bytes)) {
      problems.push(`${pluginPath}/skills/${path} differs from skills/${path}`);
    }
  }

  for (const path of files.keys()) {
    if (!path.startsWith("skills/")) continue;
    const sourcePath = path.slice("skills/".length);
    if (!sourceSkills.has(sourcePath)) {
      problems.push(`${pluginPath}/${path} is not in skills/`);
    }
  }
}

const claudePluginPath = join(
  workspaceRoot,
  "providers",
  "claude",
  "plugin",
  ".claude-plugin",
  "plugin.json",
);
const agentPluginPath = join(workspaceRoot, "providers", "agent-plugins", "plugin", "plugin.json");
const claudeMcpPath = join(workspaceRoot, "providers", "claude", "plugin", ".mcp.json");
const agentMcpPath = join(workspaceRoot, "providers", "agent-plugins", "plugin", "mcp.json");
const serverPath = join(workspaceRoot, "server.json");
const geminiPath = join(workspaceRoot, "gemini-extension.json");

const claudePlugin = readJson(claudePluginPath);
const agentPlugin = readJson(agentPluginPath);
const claudeMcp = readJson(claudeMcpPath);
const agentMcp = readJson(agentMcpPath);
const server = readJson(serverPath);
const gemini = readJson(geminiPath);

const marketplacePaths = [
  join(workspaceRoot, ".claude-plugin", "marketplace.json"),
  join(workspaceRoot, ".agents", "plugins", "marketplace.json"),
  join(workspaceRoot, ".cursor-plugin", "marketplace.json"),
];
const marketplaces = marketplacePaths.map((path) => ({ path, manifest: readJson(path) }));

// The same MCP endpoint must be advertised in both plugin packages, the registry entry and the
// Gemini CLI extension.
const urls: Array<[string, unknown]> = [
  [display(claudeMcpPath), claudeMcp?.mcpServers?.streamflow?.url],
  [display(agentMcpPath), agentMcp?.mcpServers?.streamflow?.url],
  [`${display(serverPath)} remotes[0]`, server?.remotes?.[0]?.url],
  [`${display(geminiPath)} mcpServers.streamflow.httpUrl`, gemini?.mcpServers?.streamflow?.httpUrl],
];

const declaredUrls = urls.filter(([, url]) => typeof url === "string" && url !== "") as Array<
  [string, string]
>;

if (declaredUrls.length !== urls.length) {
  problems.push(
    `MCP URL agreement: expected a url in all ${urls.length} manifests, found ${declaredUrls.length}`,
  );
} else {
  const [firstLabel, firstUrl] = declaredUrls[0];
  for (const [label, url] of declaredUrls.slice(1)) {
    if (url !== firstUrl) {
      problems.push(`MCP URL agreement: ${label} is ${url}, but ${firstLabel} is ${firstUrl}`);
    }
  }

  // Docs that quote an endpoint must quote the committed one, so prose cannot drift from the
  // manifests. The staging deployment is the documented pre-release channel, never committed in
  // a manifest; when CI pins it (STREAMFLOW_MCP_STAGING_URL) the docs must name that URL too.
  const documentedUrls = [firstUrl, process.env.STREAMFLOW_MCP_STAGING_URL].filter(
    (url): url is string => typeof url === "string" && url !== "",
  );
  for (const doc of ["README.md", "llms-install.md"]) {
    const text = readText(join(workspaceRoot, doc));
    if (text === null) continue;
    for (const url of documentedUrls) {
      if (!text.includes(url)) {
        problems.push(`${doc} does not mention ${url}`);
      }
    }
  }
}

// The registry rejects a server.json description longer than 100 characters (HTTP 422 on publish).
const serverDescription = server?.description;
if (typeof serverDescription === "string" && serverDescription.length > 100) {
  problems.push(
    `${display(serverPath)} description is ${serverDescription.length} chars (registry max 100)`,
  );
}

// Every manifest that carries a version must agree on it.
const versions: Array<[string, unknown]> = [
  [display(claudePluginPath), claudePlugin?.version],
  [display(agentPluginPath), agentPlugin?.version],
  [display(serverPath), server?.version],
  [display(geminiPath), gemini?.version],
];

for (const { path, manifest } of marketplaces) {
  if (!Array.isArray(manifest?.plugins)) continue;
  for (const entry of manifest.plugins) {
    versions.push([`${display(path)} plugins[${String(entry?.name)}]`, entry?.version]);
  }
}

const declaredVersions = versions.filter(
  ([, version]) => typeof version === "string" && version !== "",
) as Array<[string, string]>;

if (declaredVersions.length === 0) {
  problems.push("Version agreement: no versioned manifest found");
} else {
  const [firstLabel, firstVersion] = declaredVersions[0];
  for (const [label, version] of declaredVersions.slice(1)) {
    if (version !== firstVersion) {
      problems.push(`Version agreement: ${label} is ${version}, but ${firstLabel} is ${firstVersion}`);
    }
  }
}

const skillPath = join(workspaceRoot, "skills", "solana-token-lock", "SKILL.md");
const skillText = readText(skillPath);

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function parseFrontmatter(text: string): { name: string; description: string } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;

  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (field) fields[field[1]] = unquote(field[2]);
  }

  return { name: fields.name ?? "", description: fields.description ?? "" };
}

function firstWords(text: string, count: number): string[] {
  return text.trim().split(/\s+/).slice(0, count);
}

// Weakest check that still catches copy drift: both descriptions are non-empty and agree on the
// first three words. Full-sentence containment would also fail on legitimate intentional shortening.
function assertDescription(label: string, description: unknown, skillDescription: string): void {
  if (typeof description !== "string" || description.trim() === "") {
    problems.push(`${label} description is empty`);
    return;
  }

  const expected = firstWords(skillDescription, 3).join(" ");
  const actual = firstWords(description, 3).join(" ");

  if (actual !== expected) {
    problems.push(
      `${label} description starts "${actual}", but the skill description starts "${expected}"`,
    );
  }
}

if (skillText !== null) {
  const frontmatter = parseFrontmatter(skillText);

  if (frontmatter === null) {
    problems.push(`${display(skillPath)} has no frontmatter`);
  } else {
    const directory = basename(dirname(skillPath));

    if (frontmatter.name !== directory) {
      problems.push(
        `${display(skillPath)} frontmatter name "${frontmatter.name}" does not match directory "${directory}"`,
      );
    }

    if (frontmatter.description === "") {
      problems.push(`${display(skillPath)} frontmatter description is empty`);
    } else if (frontmatter.description.length > 1024) {
      problems.push(
        `${display(skillPath)} frontmatter description is ${frontmatter.description.length} chars (max 1024)`,
      );
    }

    if (frontmatter.description !== "") {
      assertDescription(
        display(claudePluginPath),
        claudePlugin?.description,
        frontmatter.description,
      );
      assertDescription(
        display(agentPluginPath),
        agentPlugin?.description,
        frontmatter.description,
      );
    }
  }

  if (/seam/i.test(skillText)) {
    problems.push(`${display(skillPath)} contains "seam" (banned word, "seamless" included)`);
  }

  for (const match of skillText.matchAll(/https?:\/\/[^\s)"'<>]+/g)) {
    if (match[0].includes("?")) {
      problems.push(`${display(skillPath)} has a URL with a query string: ${match[0]}`);
    }
  }

  // Skill text names tools; a renamed or removed server tool must not silently drift.
  const mentioned = new Set(
    [...skillText.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1])
      .filter((name) => /^(create_lock_link|build_lock_transaction|resolve_token)$/.test(name)),
  );
  // Every configured endpoint must expose every tool the skill names: production through
  // STREAMFLOW_MCP_URL, the documented pre-release staging deployment through
  // STREAMFLOW_MCP_STAGING_URL. An unset (or empty) variable skips that endpoint.
  const endpoints: Array<[string, string]> = [];
  for (const name of ["STREAMFLOW_MCP_URL", "STREAMFLOW_MCP_STAGING_URL"]) {
    const url = process.env[name];
    if (url) endpoints.push([name, url]);
  }

  if (endpoints.length === 0) {
    console.log("skill tool check: skipped (STREAMFLOW_MCP_URL and STREAMFLOW_MCP_STAGING_URL unset)");
  }

  for (const [name, mcpUrl] of endpoints) {
    try {
      const exposed = new Set(await fetchToolNames(mcpUrl));
      for (const tool of mentioned) {
        if (!exposed.has(tool)) {
          problems.push(`SKILL.md mentions ${tool}, but ${mcpUrl} does not expose it`);
        }
      }
      console.log(
        `skill tool check (${name}): ${mentioned.size} mentioned tool(s), ${exposed.size} exposed by ${mcpUrl}`,
      );
    } catch (error) {
      problems.push(
        `skill tool check (${name}) failed against ${mcpUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

async function fetchToolNames(url: string): Promise<string[]> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // The worker allows local MCP clients; a non-browser Origin keeps it happy.
      origin: "http://localhost:6274",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const payloads: unknown[] = [];

  if (contentType.includes("text/event-stream")) {
    let data: string[] = [];

    for (const line of text.split(/\r?\n/)) {
      if (line === "") {
        if (data.length > 0) {
          payloads.push(...parseFrame(data.join("\n")));
          data = [];
        }
        continue;
      }

      if (line.startsWith("data:")) {
        data.push(line.slice("data:".length).replace(/^ /, ""));
      }
    }

    if (data.length > 0) payloads.push(...parseFrame(data.join("\n")));
  } else {
    payloads.push(JSON.parse(text));
  }

  const names = new Set<string>();

  for (const payload of payloads) {
    const message = payload as {
      error?: unknown;
      result?: { tools?: Array<{ name?: unknown }> };
    };

    if (message.error !== undefined) {
      throw new Error(`JSON-RPC error: ${JSON.stringify(message.error)}`);
    }

    for (const tool of message.result?.tools ?? []) {
      if (typeof tool.name === "string") names.add(tool.name);
    }
  }

  return [...names];
}

function parseFrame(frame: string): unknown[] {
  const trimmed = frame.trim();
  if (trimmed === "" || trimmed === "[DONE]") return [];
  return [JSON.parse(trimmed)];
}

if (problems.length > 0) {
  for (const problem of problems) {
    console.error(problem);
  }
  process.exitCode = 1;
} else {
  console.log(`Providers check passed: ${pluginRoots.length} plugin roots match skills/.`);
}
