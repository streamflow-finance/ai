import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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

if (problems.length > 0) {
  for (const problem of problems) {
    console.error(problem);
  }
  process.exitCode = 1;
} else {
  console.log(`Providers check passed: ${pluginRoots.length} plugin roots match skills/.`);
}
