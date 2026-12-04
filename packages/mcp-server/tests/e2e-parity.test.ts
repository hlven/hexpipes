// End-to-end parity: every preset is compiled to a standalone `<pipe-id>-mcp.mjs`,
// run with plain `node` from an empty temp directory, and driven over stdio.
// Each tools/call result must be deep-equal to executePipe for the same params.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  compileStandaloneMcpServer,
  deriveInputSchema,
  executePipe,
} from "@hexpipes/engine";
import type { CompiledMcpArtifact, PipeGraph } from "@hexpipes/engine";
import { StdioSession } from "./e2e/stdioHarness.js";
import type { JsonRpcResponse } from "./e2e/stdioHarness.js";
import { loadAllPresets, paramNodesOf, paramVariants, wrongTypeValue } from "./helpers.js";

type ToolCallResult = { content: { type: string; text: string }[]; isError?: boolean };

function resultOf<T>(response: JsonRpcResponse): T {
  if (response.error) throw new Error("JSON-RPC error " + response.error.code + ": " + response.error.message);
  return response.result as T;
}

function compile(graph: PipeGraph): CompiledMcpArtifact {
  const compiled = compileStandaloneMcpServer(graph);
  if (!compiled.ok) throw new Error(graph.id + ": " + JSON.stringify(compiled.errors));
  return compiled.artifact;
}

describe.each(loadAllPresets().map((g) => [g.id, g] as const))("standalone %s-mcp.mjs", (pipeId, graph) => {
  const artifact = compile(graph);
  const toolName = artifact.toolName;
  let session: StdioSession;
  let nextId = 100;
  const requestIds: (string | number)[] = [];

  async function call(name: string, args: unknown): Promise<ToolCallResult> {
    const id = nextId++;
    requestIds.push(id);
    return resultOf<ToolCallResult>(await session.request(id, "tools/call", { name, arguments: args }));
  }

  beforeAll(async () => {
    expect(artifact.files.standaloneServer.name).toBe(pipeId + "-mcp.mjs");
    session = await StdioSession.start(artifact.files.standaloneServer.name, artifact.files.standaloneServer.contents);
  });

  afterAll(async () => {
    await session?.close();
  });

  it("answers initialize with protocolVersion, tools capability, and serverInfo", async () => {
    requestIds.push(1);
    const result = resultOf<{
      protocolVersion: string;
      capabilities: { tools?: unknown };
      serverInfo: { name: string; version: string };
    }>(
      await session.request(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "hexpipes-e2e", version: "1.0.0" },
      }),
    );
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(result.protocolVersion);
    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo.name).toBe(pipeId);
    expect(typeof result.serverInfo.version).toBe("string");
  });

  it("sends no reply to notifications/initialized", async () => {
    const before = session.stdoutLines.length;
    session.notify("notifications/initialized");
    // The ping reply is the very next line, so nothing was emitted for the notification.
    requestIds.push("ping-after-init");
    const ping = await session.request("ping-after-init", "ping");
    expect(ping.result).toEqual({});
    expect(session.stdoutLines.length).toBe(before + 1);
  });

  it("echoes string request ids verbatim and answers ping with {}", async () => {
    requestIds.push("ping-α #1");
    const ping = await session.request("ping-α #1", "ping");
    expect(ping).toEqual({ jsonrpc: "2.0", id: "ping-α #1", result: {} });
  });

  it("lists one tool whose inputSchema equals deriveInputSchema", async () => {
    requestIds.push(2);
    const result = resultOf<{ tools: { name: string; description: string; inputSchema: unknown }[] }>(
      await session.request(2, "tools/list", {}),
    );
    expect(result.tools).toEqual([{ name: toolName, description: graph.description, inputSchema: deriveInputSchema(graph) }]);
  });

  it.each(paramVariants(graph).map((p) => [JSON.stringify(p), p] as const))(
    "tools/call output is deep-equal to executePipe for params %s",
    async (_label, params) => {
      const expected = executePipe(graph, params);
      expect(expected.errors).toEqual([]);
      const result = await call(toolName, params);
      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(result.content[0]?.type).toBe("text");
      const text = result.content[0]?.text ?? "";
      expect(JSON.parse(text)).toEqual(expected.output);
      // Byte-level parity of the serialized payload, not only structural equality.
      expect(text).toBe(JSON.stringify(expected.output));
    },
  );

  it("treats omitted arguments as defaults", async () => {
    const id = nextId++;
    requestIds.push(id);
    const result = resultOf<ToolCallResult>(await session.request(id, "tools/call", { name: toolName }));
    expect(result.content[0]?.text).toBe(JSON.stringify(executePipe(graph, {}).output));
  });

  it("rejects an unknown method with -32601", async () => {
    requestIds.push(3);
    const response = await session.request(3, "resources/list", {});
    expect(response.error?.code).toBe(-32601);
    expect(response.id).toBe(3);
  });

  it("answers a malformed line with -32700 and keeps reading", async () => {
    const parseError = session.waitFor(null);
    session.writeLine("{\"jsonrpc\": \"2.0\", \"id\": 4, \"method\": ");
    const response = await parseError;
    expect(response.error?.code).toBe(-32700);
    requestIds.push(5);
    expect((await session.request(5, "ping")).result).toEqual({});
  });

  it("returns isError for an unknown tool", async () => {
    const result = await call("not_" + toolName, {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Unknown tool");
  });

  it("returns isError for an invalid param value", async () => {
    const p = paramNodesOf(graph)[0];
    expect(p).toBeDefined();
    if (!p) return;
    const result = await call(toolName, { [p.config.name]: wrongTypeValue(p) });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("PARAM_TYPE_MISMATCH");
    expect(result.content[0]?.text).toContain(p.config.name);
  });

  it("returns isError for an unknown argument name", async () => {
    const result = await call(toolName, { notAParam: 1 });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("notAParam");
  });

  it("keeps stdout clean: every line is a JSON-RPC 2.0 response to a sent id", () => {
    const seen: unknown[] = [];
    for (const line of session.stdoutLines) {
      const msg = JSON.parse(line) as JsonRpcResponse;
      expect(msg.jsonrpc).toBe("2.0");
      expect("result" in msg !== "error" in msg).toBe(true);
      seen.push(msg.id);
    }
    // One reply per request plus one (id null) for the malformed line, nothing else.
    expect(seen.filter((id) => id === null)).toHaveLength(1);
    expect(seen.filter((id) => id !== null).sort()).toEqual([...requestIds].sort());
    expect(session.stderr).toContain("MCP server ready on stdio");
  });
});
