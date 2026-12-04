// Integration test: the built server, spawned with plain `node`, driven by the official SDK client.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { deriveInputSchema, executePipe } from "@hexpipes/engine";
import { TOOL_NAMES } from "../src/tools.js";
import { PACKAGE_DIR, PRESET_IDS, SERVER_ENTRY, loadPresetFile } from "./helpers.js";

type TextResult = { content: { type: string; text?: string }[]; isError?: boolean };

function textOf(result: unknown): { text: string; isError: boolean } {
  const r = result as TextResult;
  const first = r.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") throw new Error("expected one text item");
  return { text: first.text, isError: r.isError === true };
}

function jsonOf(result: unknown): unknown {
  const { text, isError } = textOf(result);
  if (isError) throw new Error("tool returned isError: " + text);
  return JSON.parse(text) as unknown;
}

describe("workspace MCP server over stdio", () => {
  let client: Client;
  let transport: StdioClientTransport;
  let stderr = "";

  beforeAll(async () => {
    if (!existsSync(SERVER_ENTRY)) throw new Error("Build first: " + SERVER_ENTRY + " is missing");
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_ENTRY],
      cwd: PACKAGE_DIR,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    client = new Client({ name: "hexpipes-test", version: "1.0.0" });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  it("reports server info and logs only to stderr", () => {
    expect(client.getServerVersion()).toMatchObject({ name: "hexpipes" });
    expect(stderr).toContain("ready on stdio");
  });

  it("lists exactly the five tools with input schemas", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
    }
    const run = tools.find((t) => t.name === "run_pipe");
    expect(run?.inputSchema.required).toEqual(["id"]);
  });

  it("list_pipes returns the presets sorted by id", async () => {
    const value = jsonOf(await client.callTool({ name: "list_pipes", arguments: {} })) as { pipes: { id: string }[] };
    expect(value.pipes.map((p) => p.id)).toEqual([...PRESET_IDS]);
  });

  it("inspect_pipe returns the derived inputSchema", async () => {
    const value = jsonOf(await client.callTool({ name: "inspect_pipe", arguments: { id: "hn-signal-alchemist" } })) as {
      inputSchema: unknown;
      order: string[];
    };
    const graph = loadPresetFile("hn-signal-alchemist");
    expect(value.inputSchema).toEqual(deriveInputSchema(graph));
    expect(value.order).toHaveLength(graph.nodes.length);
  });

  it("run_pipe output equals executePipe", async () => {
    for (const id of PRESET_IDS) {
      const graph = loadPresetFile(id);
      const value = jsonOf(await client.callTool({ name: "run_pipe", arguments: { id } })) as { output: unknown };
      expect(value.output).toEqual(executePipe(graph, {}).output);
    }
    const params = { label: "security", minPriority: 4 };
    const value = jsonOf(
      await client.callTool({ name: "run_pipe", arguments: { id: "github-issue-triage", params } }),
    ) as { output: unknown };
    expect(value.output).toEqual(executePipe(loadPresetFile("github-issue-triage"), params).output);
  });

  it("validate_pipe accepts an id or an inline graph", async () => {
    const byId = jsonOf(await client.callTool({ name: "validate_pipe", arguments: { id: "incident-log-autopsy" } }));
    expect(byId).toEqual({ id: "incident-log-autopsy", valid: true, errors: [] });
    const inline = jsonOf(
      await client.callTool({ name: "validate_pipe", arguments: { graph: { version: 1, id: "x", name: "x", description: "", nodes: [], edges: [] } } }),
    ) as { valid: boolean; errors: { code: string }[] };
    expect(inline.valid).toBe(false);
    expect(inline.errors.map((e) => e.code)).toContain("OUTPUT_COUNT");
  });

  it("compile_pipe_to_mcp returns the bundle files", async () => {
    const value = jsonOf(
      await client.callTool({ name: "compile_pipe_to_mcp", arguments: { id: "cve-advisory-digest" } }),
    ) as { toolName: string; files: { path: string; contents: string }[] };
    expect(value.toolName).toBe("cve_advisory_digest");
    expect(value.files[0]?.path).toBe("cve-advisory-digest-mcp.mjs");
    expect(value.files[0]?.contents.startsWith("#!/usr/bin/env node")).toBe(true);
  });

  it("returns isError for unknown or unsafe ids and bad params", async () => {
    const unknown = textOf(await client.callTool({ name: "run_pipe", arguments: { id: "nope" } }));
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("github-issue-triage");
    const unsafe = textOf(await client.callTool({ name: "inspect_pipe", arguments: { id: "../package" } }));
    expect(unsafe.isError).toBe(true);
    const badParam = textOf(
      await client.callTool({ name: "run_pipe", arguments: { id: "incident-log-autopsy", params: { minStatus: "500" } } }),
    );
    expect(badParam.isError).toBe(true);
    expect(badParam.text).toContain("PARAM_TYPE_MISMATCH");
  });
});
