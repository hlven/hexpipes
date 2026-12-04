import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  compareOutputs,
  compileStandaloneMcpServer,
  deriveInputSchema,
  executePipe,
  extractMcpSessionModule,
  extractRunnerModule,
  parityCheck,
  serializePipe,
} from "../src/index.js";
import type { CompiledMcpArtifact, ExecutionResult, Json, JsonSchemaObject, PipeGraph } from "../src/index.js";
import { edge, graphOf, triageGraph } from "./fixtures.js";

type ServerModule = {
  runPipe: (graph: PipeGraph, params?: unknown) => ExecutionResult;
  GRAPH: PipeGraph;
  TOOL_NAME: string;
  handleMcpMessage: (message: unknown) => { [key: string]: Json } | null;
};

type SessionModule = ServerModule & {
  INPUT_SCHEMA: JsonSchemaObject;
  resetMcpSession: () => void;
};

function compile(graph: PipeGraph = triageGraph()): CompiledMcpArtifact {
  const result = compileStandaloneMcpServer(graph);
  if (!result.ok) throw new Error("compile failed: " + JSON.stringify(result.errors));
  return result.artifact;
}

async function importSource<T>(source: string): Promise<T> {
  return (await import("data:text/javascript;base64," + Buffer.from(source, "utf8").toString("base64"))) as T;
}

describe("compileStandaloneMcpServer", () => {
  const artifact = compile();
  const server = artifact.files.standaloneServer.contents;

  it("names files after the pipe id and orders the zip manifest", () => {
    expect(artifact.toolName).toBe("github_issue_triage");
    expect(artifact.zipManifest.map((f) => f.path)).toEqual([
      "github-issue-triage-mcp.mjs",
      "github-issue-triage.hexpipe.json",
      ".kiro/settings/mcp.json",
      "power/POWER.md",
      "power/mcp.json",
    ]);
    expect(artifact.files.pipeJson.contents).toBe(serializePipe(triageGraph()));
    expect(artifact.inputSchema).toEqual(deriveInputSchema(triageGraph()));
  });

  it("emits no static imports, no node: import outside the entry guard, and no eval", () => {
    expect(server.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(server).not.toMatch(/^\s*import[\s{*]/m);
    expect(server).not.toMatch(/\beval\s*\(/);
    expect(server).not.toMatch(/new\s+Function\s*\(/);
    const nodeImports = [...server.matchAll(/import\("(node:[a-z]+)"\)/g)].map((m) => m[1]);
    expect(nodeImports.sort()).toEqual(["node:fs", "node:path", "node:readline", "node:url"]);
    const guard = server.indexOf("if (typeof process !== \"undefined\" && process.versions?.node && process.argv?.[1])");
    expect(guard).toBeGreaterThan(0);
    expect(server.search(/["']node:/)).toBeGreaterThan(guard);
    expect(server).toContain("createInterface({ input: process.stdin, crlfDelay: Infinity })");
    expect(server).not.toContain("console.log");
  });

  it("writes matching Kiro snippet and Power mcp.json", () => {
    const expected = { mcpServers: { "github-issue-triage": { command: "node", args: ["github-issue-triage-mcp.mjs"] } } };
    expect(JSON.parse(artifact.files.kiroMcpSnippet.contents)).toEqual(expected);
    expect(artifact.files.powerMcpJson.contents).toBe(artifact.files.kiroMcpSnippet.contents);
  });

  it("writes POWER.md with the tool name, a param table row per param, and a kiro-cli example", () => {
    const md = artifact.files.powerMd.contents;
    expect(md).toContain("# Test pipe");
    expect(md).toContain("`github_issue_triage`");
    expect(md).toContain('| `limit` | number | `10` | any | Max issues |');
    expect(md).toContain('| `state` | string | `"open"` | `"open"`, `"closed"` | Issue state |');
    expect(md).toContain("kiro-cli chat");
  });

  it("keeps graph values out of the POWER.md shell example and shows arguments as JSON", () => {
    const g = triageGraph();
    const hostile = "$(touch pwned) `id` \"; rm -rf ~ #";
    const nodes = g.nodes.map((n) =>
      n.kind === "param" && n.config.type === "string" ? { ...n, config: { ...n.config, default: hostile, enum: [hostile, "closed"] } } : n,
    );
    const md = compile({ ...g, nodes }).files.powerMd.contents;
    const shell = /```sh\n([\s\S]*?)```/.exec(md)?.[1] ?? "";
    expect(shell).toBe("kiro-cli chat 'Call the github_issue_triage tool and summarize the result'\n");
    expect(shell).not.toContain("$(");
    const json = /Example `tools\/call` arguments[^\n]*\n\n```json\n([\s\S]*?)```/.exec(md)?.[1] ?? "";
    expect(JSON.parse(json)).toEqual({ limit: 10, state: hostile });
  });

  it("returns validation errors and no artifact for an invalid graph", () => {
    const g = triageGraph();
    const result = compileStandaloneMcpServer({ ...g, edges: [...g.edges, edge("loop", "sort-1", "sort-1")] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.code)).toContain("CYCLE_DETECTED");
  });

  it("is byte-for-byte deterministic", () => {
    expect(compile()).toEqual(artifact);
    expect(compile().files.standaloneServer.contents).toBe(server);
  });

  it("imports as a module without starting stdio and matches executePipe", async () => {
    const mod = await importSource<ServerModule>(server);
    const paramSets: Array<Record<string, string | number | boolean>> = [{}, { state: "closed" }, { limit: 1 }];
    for (const params of paramSets) {
      expect(mod.runPipe(mod.GRAPH, params).output).toEqual(executePipe(triageGraph(), params).output);
      expect(parityCheck(triageGraph(), params, mod.runPipe(mod.GRAPH, params).output).parity).toBe(true);
    }
  });

  it("extractRunnerModule yields browser-safe ESM exporting runPipe and GRAPH", async () => {
    const runnerModule = extractRunnerModule(server);
    expect(runnerModule).not.toMatch(/["']node:/);
    expect(runnerModule).not.toContain("process");
    expect(runnerModule).toMatch(/export \{ runPipe, GRAPH \};\n$/);
    const mod = await importSource<ServerModule>(runnerModule);
    expect(mod.runPipe(mod.GRAPH, { limit: 2 }).output).toEqual(executePipe(triageGraph(), { limit: 2 }).output);
    expect(() => extractRunnerModule("const x = 1;")).toThrow();
  });

  it("extractRunnerModule ignores marker text inside graph string data", async () => {
    const markers = [
      "// ---- BEGIN HEXPIPES GRAPH ----",
      "// ---- END HEXPIPES GRAPH ----",
      "// ---- BEGIN HEXPIPES RUNNER ----",
      "// ---- END HEXPIPES RUNNER ----",
    ];
    const g = triageGraph();
    const nodes = g.nodes.map((n) =>
      n.kind === "output"
        ? { ...n, config: { ...n.config, metadata: { note: markers.join(" "), multiline: "\n" + markers.join("\n") + "\n" } } }
        : n,
    );
    const graph: PipeGraph = { ...g, description: markers[1] + "\n" + markers[3], nodes };
    const runnerModule = extractRunnerModule(compile(graph).files.standaloneServer.contents);
    const mod = await importSource<ServerModule>(runnerModule);
    expect(compareOutputs(graph, mod.GRAPH).parity).toBe(true);
    expect(compareOutputs(executePipe(graph).output, mod.runPipe(mod.GRAPH).output).parity).toBe(true);
  });

  it("extractMcpSessionModule ignores PROTOCOL marker text inside graph string data", async () => {
    const markers = ["// ---- BEGIN HEXPIPES PROTOCOL ----", "// ---- END HEXPIPES PROTOCOL ----"];
    const g = triageGraph();
    const graph: PipeGraph = { ...g, description: "\n" + markers.join("\n") + "\n" };
    const mod = await importSource<SessionModule>(extractMcpSessionModule(compile(graph).files.standaloneServer.contents));
    expect(compareOutputs(graph, mod.GRAPH).parity).toBe(true);
    const list = mod.handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect((list?.result as { tools: { description: string }[] }).tools[0]?.description).toBe(graph.description);
  });
});

describe("extractMcpSessionModule (in-browser MCP console)", () => {
  const graph = triageGraph();
  const server = compile(graph).files.standaloneServer.contents;

  it("wraps TOOL_NAME, INPUT_SCHEMA and handleMcpMessage in a PROTOCOL block free of process and node:", () => {
    const begin = server.indexOf("\n// ---- BEGIN HEXPIPES PROTOCOL ----\n");
    const end = server.indexOf("\n// ---- END HEXPIPES PROTOCOL ----\n");
    expect(begin).toBeGreaterThan(server.indexOf("\n// ---- END HEXPIPES RUNNER ----\n"));
    expect(end).toBeGreaterThan(begin);
    const protocol = server.slice(begin, end);
    for (const name of ["const TOOL_NAME =", "const INPUT_SCHEMA =", "function handleMcpMessage(", "function resetMcpSession("]) {
      expect(protocol).toContain(name);
    }
    expect(protocol).not.toMatch(/node:/);
    expect(protocol).not.toMatch(/\bprocess\b/);
    const after = server.slice(end);
    expect(after).toContain("function mcpStartStdio(");
    expect(after).toContain("response = handleMcpMessage(message);");
    expect(after).toContain("export { runPipe, GRAPH, TOOL_NAME, INPUT_SCHEMA, handleMcpMessage, resetMcpSession };");
  });

  it("contains zero node: or process references", () => {
    const session = extractMcpSessionModule(server);
    expect(session).not.toMatch(/["'`]node:/);
    expect(session).not.toMatch(/\bprocess\b/);
    expect(session).not.toContain("mcpStartStdio");
    expect(session).toMatch(/export \{ runPipe, GRAPH, TOOL_NAME, INPUT_SCHEMA, handleMcpMessage, resetMcpSession \};\n$/);
    expect(extractMcpSessionModule(server.replace(/\n/g, "\r\n"))).toBe(session);
    expect(() => extractMcpSessionModule(extractRunnerModule(server))).toThrow();
  });

  it("runs initialize -> notifications/initialized -> tools/list -> tools/call bit-for-bit with executePipe", async () => {
    const mod = await importSource<SessionModule>(extractMcpSessionModule(server));
    const full = await importSource<SessionModule>(server);
    expect(mod.TOOL_NAME).toBe(full.TOOL_NAME);
    expect(mod.INPUT_SCHEMA).toEqual(deriveInputSchema(graph));
    const paramSets: Array<Record<string, string | number | boolean>> = [{}, { state: "closed" }, { limit: 1 }];
    for (const [i, params] of paramSets.entries()) {
      mod.resetMcpSession();
      full.resetMcpSession();
      const sequence: unknown[] = [
        { jsonrpc: "2.0", id: i * 10 + 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "list-" + i, method: "tools/list" },
        { jsonrpc: "2.0", id: i * 10 + 2, method: "tools/call", params: { name: mod.TOOL_NAME, arguments: params } },
      ];
      const replies = sequence.map((m) => mod.handleMcpMessage(m));
      // The extracted module answers exactly like the full standalone file.
      expect(JSON.stringify(replies)).toBe(JSON.stringify(sequence.map((m) => full.handleMcpMessage(m))));
      const [init, notified, list, call] = replies;
      expect(init).toEqual({
        jsonrpc: "2.0",
        id: i * 10 + 1,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: graph.id, version: "1.0.0" },
        },
      });
      expect(notified).toBeNull();
      expect(list).toEqual({
        jsonrpc: "2.0",
        id: "list-" + i,
        result: { tools: [{ name: mod.TOOL_NAME, description: graph.description, inputSchema: deriveInputSchema(graph) }] },
      });
      expect(call?.id).toBe(i * 10 + 2);
      const result = call?.result as { content: { type: string; text: string }[]; isError?: boolean };
      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(result.content[0]?.type).toBe("text");
      const expected = executePipe(graph, params).output;
      expect(result.content[0]?.text).toBe(JSON.stringify(expected));
      expect(compareOutputs(expected, JSON.parse(result.content[0]?.text ?? "null") as Json).parity).toBe(true);
    }
  });
});

describe("standalone server protocol (in-process)", () => {
  const graph = graphOf(
    [
      { id: "src", kind: "source", config: { records: [{ v: 1 }, { v: 2 }, { v: 3 }] } },
      { id: "p", kind: "param", config: { name: "min", type: "number", default: 2, description: "Minimum v" } },
      { id: "f", kind: "filter", config: { combinator: "and", predicates: [{ field: "v", op: "gte", value: "{{min}}" }] } },
      { id: "out", kind: "output", config: { name: "o", shape: "records" } },
    ],
    [edge("e1", "src", "f"), edge("e2", "f", "out")],
    "demo.pipe",
  );
  const loaded = importSource<ServerModule>(compile(graph).files.standaloneServer.contents);

  it("answers initialize, ping, tools/list and tools/call", async () => {
    const { handleMcpMessage, TOOL_NAME } = await loaded;
    expect(TOOL_NAME).toBe("demo_pipe");
    const init = handleMcpMessage({ jsonrpc: "2.0", id: "abc", method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect(init).toEqual({
      jsonrpc: "2.0",
      id: "abc",
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "demo.pipe", version: "1.0.0" },
      },
    });
    const future = handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect((future?.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25");
    expect(handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(handleMcpMessage({ jsonrpc: "2.0", id: 0, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 0, result: {} });
    expect(handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { tools: [{ name: "demo_pipe", description: graph.description, inputSchema: deriveInputSchema(graph) }] },
    });
    const call = handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "demo_pipe", arguments: { min: 3 } } });
    const text = ((call?.result as { content: { text: string }[] }).content[0] as { text: string }).text;
    expect(JSON.parse(text)).toEqual(executePipe(graph, { min: 3 }).output);
  });

  it("reports tool and method failures", async () => {
    const { handleMcpMessage } = await loaded;
    const isError = (msg: unknown): boolean => (handleMcpMessage(msg)?.result as { isError?: boolean } | undefined)?.isError === true;
    expect(isError({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } })).toBe(true);
    expect(isError({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "demo_pipe", arguments: { min: "x" } } })).toBe(true);
    expect(isError({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "demo_pipe", arguments: { extra: 1 } } })).toBe(true);
    expect(handleMcpMessage({ jsonrpc: "2.0", id: 7, method: "resources/list" })).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32601, message: "Method not found: resources/list" },
    });
  });

  it("rejects envelopes with a wrong jsonrpc version or an invalid id with -32600", async () => {
    const { handleMcpMessage } = await loaded;
    const invalid = (id: Json) => ({ jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } });
    expect(handleMcpMessage({ id: 1, method: "ping" })).toEqual(invalid(1));
    expect(handleMcpMessage({ jsonrpc: "1.0", id: "a", method: "ping" })).toEqual(invalid("a"));
    expect(handleMcpMessage({ jsonrpc: 2, id: 2, method: "tools/list" })).toEqual(invalid(2));
    expect(handleMcpMessage({ jsonrpc: "1.0", method: "notifications/initialized" })).toEqual(invalid(null));
    for (const id of [{ x: 1 }, [1], true, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(handleMcpMessage({ jsonrpc: "2.0", id, method: "ping" })).toEqual(invalid(null));
    }
    expect(handleMcpMessage({ jsonrpc: "2.0", id: null, method: "ping" })).toEqual({ jsonrpc: "2.0", id: null, result: {} });
  });
});

describe("standalone server over stdio", () => {
  // A directory name with a space and '#' exercises the Windows-safe entry guard.
  const dir = mkdtempSync(join(tmpdir(), "hexpipes cli #"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("runs with plain node and speaks newline-delimited JSON-RPC", async () => {
    const artifact = compile();
    const file = join(dir, artifact.files.standaloneServer.name);
    writeFileSync(file, artifact.files.standaloneServer.contents, "utf8");
    const child = spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const lines = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      "this is not json",
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "github_issue_triage", arguments: { limit: 2 } } }),
    ];
    child.stdin.end(lines.join("\r\n") + "\r\n");
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code).toBe(0);
    expect(stderr).toContain("MCP server ready");
    const replies = stdout.trim().split("\n").map((l) => JSON.parse(l) as { id: Json; result?: Json; error?: { code: number } });
    expect(replies.map((r) => r.id)).toEqual([1, null, 2, 3]);
    expect((replies[0]?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
    expect(replies[1]?.error?.code).toBe(-32700);
    expect(replies[2]?.result).toEqual({});
    const text = ((replies[3]?.result as { content: { text: string }[] }).content[0] as { text: string }).text;
    expect(JSON.parse(text)).toEqual(executePipe(triageGraph(), { limit: 2 }).output);
  }, 20000);
});

describe("embedded data with a __proto__ key (PBT Property 11 regression)", () => {
  // fast-check counterexample: an output node with metadata { source: { "__proto__": null } }.
  // Embedding the JSON text as an object literal turned the key into a prototype
  // assignment, so the compiled GRAPH lost it and parity broke.
  it("keeps __proto__ as an own key in GRAPH and in the compiled output", async () => {
    const meta: { [key: string]: Json } = {};
    Object.defineProperty(meta, "__proto__", { value: null, enumerable: true, writable: true, configurable: true });
    const record: { [key: string]: Json } = { id: 1 };
    Object.defineProperty(record, "__proto__", { value: "x", enumerable: true, writable: true, configurable: true });
    const graph = graphOf(
      [
        { id: "src", kind: "source", config: { records: [record] } },
        { id: "out", kind: "output", config: { name: "o", shape: "summary", metadata: { source: meta } } },
      ],
      [edge("e1", "src", "out")],
    );
    const server = compile(graph).files.standaloneServer.contents;
    expect(server).toContain('["__proto__"]: null');
    expect(server).toContain('"description": "A pipe used in tests"');
    const mod = await importSource<ServerModule>(server);
    expect(compareOutputs(graph, mod.GRAPH).parity).toBe(true);
    expect(compareOutputs(executePipe(graph).output, mod.runPipe(mod.GRAPH).output).parity).toBe(true);
    const runnerOnly = await importSource<ServerModule>(extractRunnerModule(server));
    expect(compareOutputs(executePipe(graph).output, runnerOnly.runPipe(runnerOnly.GRAPH).output).parity).toBe(true);
  });
});

describe("compareOutputs", () => {
  it("reports parity with a hash, or the first differing JSON pointer", () => {
    const a = { summary: { n: 1 }, records: [{ x: 1 }, { x: 2 }] };
    const same = compareOutputs(a, { records: [{ x: 1 }, { x: 2 }], summary: { n: 1 } });
    expect(same.parity).toBe(true);
    expect(compareOutputs(a, { summary: { n: 1 }, records: [{ x: 1 }, { x: 3 }] })).toEqual({
      parity: false,
      firstDifferingPath: "/records/1/x",
    });
    expect(compareOutputs(a, { summary: { n: 1 }, records: [{ x: 1 }] })).toEqual({ parity: false, firstDifferingPath: "/records/1" });
    expect(compareOutputs([1], { a: 1 })).toEqual({ parity: false, firstDifferingPath: "" });
    expect(compareOutputs({ "a/b": 1 }, { "a/b": 2 })).toEqual({ parity: false, firstDifferingPath: "/a~1b" });
    const withOwnProto = JSON.parse('{"__proto__":{}}') as Json;
    expect(compareOutputs(withOwnProto, {})).toEqual({ parity: false, firstDifferingPath: "/__proto__" });
    expect(compareOutputs({}, withOwnProto)).toEqual({ parity: false, firstDifferingPath: "/__proto__" });
  });
});
