#!/usr/bin/env node
// @hexpipes/mcp-server: MCP stdio server over the bundled `.hexpipe.json` pipes.
// stdout belongs to the MCP transport; every diagnostic goes to stderr.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PipeRegistry, PipeRegistryError } from "./pipes.js";
import { compilePipeToMcp, inspectPipe, listPipes, runPipe, validatePipe } from "./tools.js";
import type { ToolResult } from "./tools.js";

const SERVER_NAME = "hexpipes";
const SERVER_VERSION = "1.0.0";

function log(message: string): void {
  process.stderr.write("[hexpipes-mcp] " + message + "\n");
}

function toCallToolResult<T>(result: ToolResult<T>): CallToolResult {
  if (result.isError) return { content: [{ type: "text", text: result.message }], isError: true };
  return { content: [{ type: "text", text: JSON.stringify(result.value, null, 2) }] };
}

/**
 * Runs a tool handler and turns unexpected exceptions into a generic tool
 * error. Exception details (which can include absolute host paths) go to
 * stderr only; clients see a fixed message, or the message of a
 * `PipeRegistryError`, which is client-safe by construction.
 */
async function guarded<T>(work: () => Promise<ToolResult<T>>): Promise<CallToolResult> {
  try {
    return toCallToolResult(await work());
  } catch (error) {
    log("tool failed: " + (error instanceof Error && error.stack ? error.stack : String(error)));
    const text = error instanceof PipeRegistryError ? error.message : "Internal error. See the server log for details.";
    return { content: [{ type: "text", text }], isError: true };
  }
}

const pipeId = z.string().describe("Pipe id, e.g. \"github-issue-triage\" (see list_pipes)");

function createServer(registry: PipeRegistry = new PipeRegistry()): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "list_pipes",
    {
      title: "List pipes",
      description: "Lists every bundled HEXPIPES pipe with its id, name, description, and parameter names, sorted by id.",
      inputSchema: {},
    },
    () => guarded(() => listPipes(registry)),
  );

  server.registerTool(
    "inspect_pipe",
    {
      title: "Inspect pipe",
      description: "Returns a pipe's nodes, edges, deterministic topological order, and the MCP inputSchema derived from its param nodes.",
      inputSchema: { id: pipeId },
    },
    ({ id }) => guarded(() => inspectPipe(registry, id)),
  );

  server.registerTool(
    "run_pipe",
    {
      title: "Run pipe",
      description:
        "Runs a pipe deterministically with optional runtime params and returns its output plus per-node inCount/outCount/droppedCount.",
      inputSchema: {
        id: pipeId,
        params: z
          .record(z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("Runtime parameter values keyed by param name; omitted params use their defaults"),
      },
    },
    ({ id, params }) => guarded(() => runPipe(registry, id, params ?? {})),
  );

  server.registerTool(
    "validate_pipe",
    {
      title: "Validate pipe",
      description:
        "Validates a bundled pipe by id, or an inline PipeGraph (JSON text or object), and returns the structured validation errors.",
      inputSchema: {
        id: pipeId.optional(),
        graph: z
          .union([z.string(), z.record(z.unknown())])
          .optional()
          .describe("Inline .hexpipe.json content, as text or a JSON object"),
      },
    },
    ({ id, graph }) => {
      const input: { id?: string; graph?: string | { [key: string]: unknown } } = {};
      if (id !== undefined) input.id = id;
      if (graph !== undefined) input.graph = graph;
      return guarded(() => validatePipe(registry, input));
    },
  );

  server.registerTool(
    "compile_pipe_to_mcp",
    {
      title: "Compile pipe to MCP",
      description:
        "Compiles a pipe into a zero-dependency standalone MCP server (<pipe-id>-mcp.mjs) plus its .hexpipe.json, .kiro/settings/mcp.json snippet, and Kiro Power bundle.",
      inputSchema: { id: pipeId },
    },
    ({ id }) => guarded(() => compilePipeToMcp(registry, id)),
  );

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  log("ready on stdio (" + SERVER_NAME + " " + SERVER_VERSION + ")");
}

main().catch((error: unknown) => {
  log("fatal: " + (error instanceof Error && error.stack ? error.stack : String(error)));
  process.exit(1);
});
