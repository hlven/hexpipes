// Consistency checks for the workspace Kiro Power bundle in `power/`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/tools.js";
import { PACKAGE_DIR, PRESET_IDS, REPO_ROOT, loadPresetFile, paramNodesOf } from "./helpers.js";

const POWER_DIR = join(REPO_ROOT, "power");
const powerMd = readFileSync(join(POWER_DIR, "POWER.md"), "utf8");
const skillMd = readFileSync(join(POWER_DIR, "skills", "pipe-compiler", "SKILL.md"), "utf8");

/** Minimal YAML frontmatter reader for `key: value` lines (values may be JSON strings or arrays). */
function frontmatter(text: string): { [key: string]: unknown } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) throw new Error("missing frontmatter");
  const out: { [key: string]: unknown } = {};
  for (const line of (match[1] as string).split(/\r?\n/)) {
    const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const raw = (m[2] as string).trim();
    out[m[1] as string] = raw.startsWith("\"") || raw.startsWith("[") ? (JSON.parse(raw) as unknown) : raw;
  }
  return out;
}

describe("power/mcp.json", () => {
  const config = JSON.parse(readFileSync(join(POWER_DIR, "mcp.json"), "utf8")) as {
    mcpServers: { [name: string]: { command: string; args: string[] } };
  };

  it("registers the workspace server with node", () => {
    expect(Object.keys(config.mcpServers)).toEqual(["hexpipes"]);
    expect(config.mcpServers.hexpipes).toEqual({ command: "node", args: ["packages/mcp-server/dist/index.js"] });
  });

  it("points at the mcp-server build output", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as { bin: { [k: string]: string } };
    const entry = config.mcpServers.hexpipes?.args[0] as string;
    expect(join(REPO_ROOT, entry)).toBe(join(PACKAGE_DIR, pkg.bin["hexpipes-mcp"] as string));
    expect(existsSync(join(REPO_ROOT, entry))).toBe(true);
  });
});

describe("power/POWER.md", () => {
  it("has the required frontmatter", () => {
    expect(frontmatter(powerMd)).toEqual({
      name: "hexpipes",
      displayName: "HEXPIPES Dataflow & MCP Compiler",
      description: expect.any(String),
      keywords: ["hexpipes", "pipes", "dataflow", "mcp-compiler", "triage", "etl"],
      author: "HEXPIPES",
    });
  });

  it("documents every registered tool", () => {
    for (const tool of TOOL_NAMES) expect(powerMd).toContain("`" + tool + "`");
  });

  it("registers exactly the documented tools in src/index.ts", () => {
    const source = readFileSync(join(PACKAGE_DIR, "src", "index.ts"), "utf8");
    const registered = [...source.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    expect(registered).toEqual([...TOOL_NAMES]);
  });

  it("lists every preset with its parameters", () => {
    for (const id of PRESET_IDS) {
      expect(powerMd).toContain("`" + id + "`");
      for (const p of paramNodesOf(loadPresetFile(id))) expect(powerMd).toContain("`" + p.config.name + "`");
    }
  });

  it("includes kiro-cli example prompts", () => {
    expect(powerMd).toMatch(/kiro-cli chat "/);
  });
});

describe("power/skills/pipe-compiler/SKILL.md", () => {
  it("has name and description frontmatter", () => {
    const fm = frontmatter(skillMd);
    expect(fm.name).toBe("pipe-compiler");
    expect(typeof fm.description).toBe("string");
  });

  it("covers compiling and registering a pipe", () => {
    expect(skillMd).toContain("compile_pipe_to_mcp");
    expect(skillMd).toContain(".kiro/settings/mcp.json");
    expect(skillMd).toContain("-mcp.mjs");
    expect(skillMd).toContain("\"mcpServers\"");
  });
});
