// Standalone MCP server codegen. Pure string templates: the same graph always
// yields byte-identical files (no timestamps, no environment values).
import type { CompileResult, CompiledMcpArtifact, JsonSchemaObject, ParamNode, PipeGraph } from "./types.js";
import { compareStrings } from "./json.js";
import { validateGraph } from "./validate.js";
import { deriveInputSchema } from "./schema.js";
import { serializePipe } from "./serialize.js";
import { RUNNER_SOURCE } from "./runner.source.js";

export const SERVER_VERSION = "1.0.0";

/** MCP protocol revisions the standalone server accepts, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export const GRAPH_BEGIN_MARKER = "// ---- BEGIN HEXPIPES GRAPH ----";
export const GRAPH_END_MARKER = "// ---- END HEXPIPES GRAPH ----";
export const RUNNER_BEGIN_MARKER = "// ---- BEGIN HEXPIPES RUNNER ----";
export const RUNNER_END_MARKER = "// ---- END HEXPIPES RUNNER ----";
export const PROTOCOL_BEGIN_MARKER = "// ---- BEGIN HEXPIPES PROTOCOL ----";
export const PROTOCOL_END_MARKER = "// ---- END HEXPIPES PROTOCOL ----";

/** MCP tool name: the pipe id with every character outside [A-Za-z0-9_] replaced by `_`. */
export function toolNameFor(pipeId: string): string {
  return pipeId.replace(/[^A-Za-z0-9_]/g, "_");
}

// Pure JSON-RPC 2.0 protocol layer of the emitted file (inside the PROTOCOL
// markers, after TOOL_NAME and INPUT_SCHEMA). Plain JavaScript; it calls the
// embedded runPipe and reads GRAPH, TOOL_NAME, INPUT_SCHEMA. It must never
// reference `process` or `node:` modules so it also runs in the browser.
const PROTOCOL_SOURCE = `const SERVER_VERSION = ${JSON.stringify(SERVER_VERSION)};
const SUPPORTED_PROTOCOL_VERSIONS = ${JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS)};
let mcpInitialized = false;

function mcpIsObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mcpResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function mcpError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function mcpToolError(id, text) {
  return mcpResult(id, { content: [{ type: "text", text }], isError: true });
}

function mcpCallTool(id, params) {
  const request = mcpIsObject(params) ? params : {};
  if (request.name !== TOOL_NAME) {
    return mcpToolError(id, "Unknown tool: " + String(request.name) + ". This server provides " + TOOL_NAME + ".");
  }
  const args = request.arguments === undefined || request.arguments === null ? {} : request.arguments;
  if (!mcpIsObject(args)) return mcpToolError(id, "Tool arguments must be a JSON object.");
  const unknown = Object.keys(args)
    .filter((key) => !Object.prototype.hasOwnProperty.call(INPUT_SCHEMA.properties, key))
    .sort();
  if (unknown.length > 0) return mcpToolError(id, "Unknown argument(s): " + unknown.join(", "));
  let result;
  try {
    result = runPipe(GRAPH, args);
  } catch (error) {
    return mcpToolError(id, "Pipe execution failed: " + (error instanceof Error ? error.message : String(error)));
  }
  if (result.errors.length > 0) {
    return mcpToolError(id, result.errors.map((e) => e.code + ": " + e.message).join("\\n"));
  }
  return mcpResult(id, { content: [{ type: "text", text: JSON.stringify(result.output) }] });
}

/** JSON-RPC 2.0 ids are a string, a finite number, or null. */
function mcpIsValidId(id) {
  return id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

/** Handles one parsed JSON-RPC message. Returns the response, or null when none is due. */
function handleMcpMessage(message) {
  if (!mcpIsObject(message)) return mcpError(null, -32600, "Invalid Request");
  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  if (hasId && !mcpIsValidId(message.id)) return mcpError(null, -32600, "Invalid Request");
  if (message.jsonrpc !== "2.0") return mcpError(hasId ? message.id : null, -32600, "Invalid Request");
  if (typeof message.method !== "string") {
    if (!hasId || "result" in message || "error" in message) return null;
    return mcpError(message.id, -32600, "Invalid Request");
  }
  if (!hasId) {
    if (message.method === "notifications/initialized") mcpInitialized = true;
    return null;
  }
  const id = message.id;
  const params = message.params;
  switch (message.method) {
    case "initialize": {
      const requested = mcpIsObject(params) ? params.protocolVersion : undefined;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
      return mcpResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: GRAPH.id, version: SERVER_VERSION },
      });
    }
    case "ping":
      return mcpResult(id, {});
    case "tools/list":
      return mcpResult(id, { tools: [{ name: TOOL_NAME, description: GRAPH.description, inputSchema: INPUT_SCHEMA }] });
    case "tools/call":
      return mcpCallTool(id, params);
    default:
      return mcpError(id, -32601, "Method not found: " + message.method);
  }
}

/** Resets session state so an embedding host (browser console, tests) can replay a fresh session. */
function resetMcpSession() {
  mcpInitialized = false;
}`;

// Node-only stdio transport and entry guard, emitted after the PROTOCOL block.
// It feeds each stdin line to the same handleMcpMessage.
const STDIO_SOURCE = `function mcpStartStdio(createInterface) {
  const send = (message) => {
    process.stdout.write(JSON.stringify(message) + "\\n");
  };
  const log = (text) => {
    process.stderr.write("[hexpipes] " + text + "\\n");
  };
  process.on("uncaughtException", (error) => log(error instanceof Error && error.stack ? error.stack : String(error)));
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (rawLine) => {
    const line = rawLine.replace(/^\\uFEFF/, "");
    if (line.trim() === "") return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send(mcpError(null, -32700, "Parse error"));
      return;
    }
    let response;
    try {
      response = handleMcpMessage(message);
    } catch (error) {
      log(error instanceof Error && error.stack ? error.stack : String(error));
      const id = mcpIsObject(message) && mcpIsValidId(message.id) ? message.id : null;
      response = mcpError(id, -32603, "Internal error");
    }
    if (response) send(response);
  });
  log(GRAPH.id + " MCP server ready on stdio (tool: " + TOOL_NAME + ")");
}

export { runPipe, GRAPH, TOOL_NAME, INPUT_SCHEMA, handleMcpMessage, resetMcpSession };

// Entry point. No static node: imports, so these exact bytes also load as a
// browser module (Run Parity) and as an import in tests without touching stdin.
if (typeof process !== "undefined" && process.versions?.node && process.argv?.[1]) {
  const [{ pathToFileURL }, { resolve }] = await Promise.all([import("node:url"), import("node:path")]);
  let isMain = import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  if (!isMain) {
    try {
      const { realpathSync } = await import("node:fs");
      const real = realpathSync.native(process.argv[1]);
      isMain = import.meta.url === pathToFileURL(real).href;
    } catch {
      isMain = false;
    }
  }
  if (isMain) {
    const { createInterface } = await import("node:readline");
    mcpStartStdio(createInterface);
  }
}
`;

function escapeTableCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function paramNodes(graph: PipeGraph): ParamNode[] {
  return graph.nodes
    .filter((n): n is ParamNode => n.kind === "param")
    .slice()
    .sort((a, b) => compareStrings(a.config.name, b.config.name));
}

/**
 * Turns JSON text into an equivalent JavaScript object literal. JSON and JS
 * differ on one key: in a literal, `"__proto__": v` sets the prototype instead
 * of defining an own property, so the key would vanish from the embedded data.
 * A computed key (`["__proto__"]: v`) always defines an own property. The
 * pattern only matches structural keys: a quote preceded by `{`, `,`, or
 * whitespace is never an escaped quote inside a JSON string.
 */
export function jsonToJsLiteral(jsonText: string): string {
  return jsonText.replace(/([{,]\s*)"__proto__"(\s*):/g, '$1["__proto__"]$2:');
}

function renderStandaloneServer(graph: PipeGraph, toolName: string, inputSchema: JsonSchemaObject): string {
  const fileName = graph.id + "-mcp.mjs";
  return [
    "#!/usr/bin/env node",
    "// " + fileName + ": standalone MCP server generated by @hexpipes/engine from pipe \"" + graph.id + "\".",
    "// Zero dependencies. Run with: node " + fileName,
    "// stdout carries JSON-RPC only; diagnostics go to stderr.",
    GRAPH_BEGIN_MARKER,
    "const GRAPH = " + jsonToJsLiteral(serializePipe(graph)) + ";",
    GRAPH_END_MARKER,
    RUNNER_BEGIN_MARKER,
    RUNNER_SOURCE.replace(/\n$/, ""),
    RUNNER_END_MARKER,
    PROTOCOL_BEGIN_MARKER,
    "const TOOL_NAME = " + JSON.stringify(toolName) + ";",
    "const INPUT_SCHEMA = " + jsonToJsLiteral(JSON.stringify(inputSchema, null, 2)) + ";",
    PROTOCOL_SOURCE,
    PROTOCOL_END_MARKER,
    STDIO_SOURCE,
  ].join("\n");
}

function renderPowerMd(graph: PipeGraph, toolName: string, snippet: string): string {
  const params = paramNodes(graph);
  const lines: string[] = [
    "---",
    "name: " + JSON.stringify(graph.id),
    "displayName: " + JSON.stringify(graph.name),
    "description: " + JSON.stringify(graph.description),
    "keywords: " + JSON.stringify(["hexpipes", "mcp", "pipe", graph.id]),
    "---",
    "",
    "# " + graph.name,
    "",
    graph.description,
    "",
    "This Power runs the HEXPIPES pipe `" + graph.id + "` as a deterministic MCP tool. The same arguments always return the same output, identical to the HEXPIPES Studio preview.",
    "",
    "## Tool",
    "",
    "`" + toolName + "`",
    "",
    "## Parameters",
    "",
  ];
  if (params.length === 0) {
    lines.push("This pipe takes no parameters.");
  } else {
    lines.push("| Name | Type | Default | Allowed values | Description |", "| --- | --- | --- | --- | --- |");
    for (const p of params) {
      const allowed = p.config.enum ? p.config.enum.map((v) => "`" + escapeTableCell(JSON.stringify(v)) + "`").join(", ") : "any";
      lines.push(
        "| `" + p.config.name + "` | " + p.config.type + " | `" + escapeTableCell(JSON.stringify(p.config.default)) + "` | " +
          allowed + " | " + escapeTableCell(p.config.description) + " |",
      );
    }
  }
  // Graph values never go inside the shell command: the prompt is a fixed
  // string naming only the tool (toolName is limited to [A-Za-z0-9_]), and the
  // example arguments are shown as data in a separate JSON block.
  const exampleArgs: { [name: string]: string | number | boolean } = {};
  for (const p of params) {
    Object.defineProperty(exampleArgs, p.config.name, { value: p.config.default, enumerable: true, writable: true, configurable: true });
  }
  lines.push(
    "",
    "## Setup",
    "",
    "1. Put `" + graph.id + "-mcp.mjs` in your workspace root. It needs Node.js 18 or later and no `npm install`.",
    "2. Register it in `.kiro/settings/mcp.json`:",
    "",
    "```json",
    snippet.replace(/\n$/, ""),
    "```",
    "",
    "## Example",
    "",
    "```sh",
    "kiro-cli chat 'Call the " + toolName + " tool and summarize the result'",
    "```",
    "",
    "Example `tools/call` arguments (the parameter defaults):",
    "",
    "```json",
    JSON.stringify(exampleArgs, null, 2),
    "```",
    "",
  );
  return lines.join("\n");
}

/**
 * Compiles a valid graph into the standalone server, `.hexpipe.json`, Kiro
 * config snippet, and Power bundle. Invalid graphs return their validation
 * errors and no artifact.
 */
export function compileStandaloneMcpServer(graph: PipeGraph): CompileResult {
  const errors = validateGraph(graph);
  if (errors.length > 0) return { ok: false, errors };

  const toolName = toolNameFor(graph.id);
  const inputSchema = deriveInputSchema(graph);
  const serverFile = graph.id + "-mcp.mjs";
  const pipeFile = graph.id + ".hexpipe.json";
  const registration = {
    mcpServers: { [graph.id]: { command: "node", args: [serverFile] } },
  };
  const snippet = JSON.stringify(registration, null, 2) + "\n";

  const files: CompiledMcpArtifact["files"] = {
    standaloneServer: { name: serverFile, contents: renderStandaloneServer(graph, toolName, inputSchema) },
    pipeJson: { name: pipeFile, contents: serializePipe(graph) },
    kiroMcpSnippet: { name: ".kiro/settings/mcp.json", contents: snippet },
    powerMd: { name: "power/POWER.md", contents: renderPowerMd(graph, toolName, snippet) },
    powerMcpJson: { name: "power/mcp.json", contents: snippet },
  };
  const zipManifest = [
    files.standaloneServer,
    files.pipeJson,
    files.kiroMcpSnippet,
    files.powerMd,
    files.powerMcpJson,
  ].map((f) => ({ path: f.name, contents: f.contents }));

  return { ok: true, artifact: { files, zipManifest, inputSchema, toolName } };
}
