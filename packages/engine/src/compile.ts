// Standalone MCP server codegen. Pure string templates: the same graph always
// yields byte-identical files (no timestamps, no environment values).
import type { CompileResult, CompiledMcpArtifact, JsonSchemaObject, LiveGithubIssuesSource, ParamNode, PipeGraph, SourceNode } from "./types.js";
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

function mcpValidateCallRequest(params) {
  const request = mcpIsObject(params) ? params : {};
  if (request.name !== TOOL_NAME) {
    return { ok: false, error: "Unknown tool: " + String(request.name) + ". This server provides " + TOOL_NAME + "." };
  }
  const args = request.arguments === undefined ? {} : request.arguments;
  if (!mcpIsObject(args)) return { ok: false, error: "Tool arguments must be a JSON object." };
  const unknown = Object.keys(args)
    .filter((key) => !Object.prototype.hasOwnProperty.call(INPUT_SCHEMA.properties, key))
    .sort();
  if (unknown.length > 0) return { ok: false, error: "Unknown argument(s): " + unknown.join(", ") };
  return { ok: true, args };
}

function mcpCallTool(id, params) {
  const checked = mcpValidateCallRequest(params);
  if (!checked.ok) return mcpToolError(id, checked.error);
  let result;
  try {
    result = runPipe(GRAPH, checked.args);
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

// Node-only live GitHub refresh helper emitted ONLY for live-configured exports
// (after PROTOCOL_END_MARKER, never included in browser-extracted session modules).
const LIVE_GITHUB_STDIO_SOURCE = `const LIVE_FETCH_TIMEOUT_MS = 10000;
const LIVE_MAX_BYTES = 2 * 1024 * 1024;
const LIVE_REPO_SEG = /^[A-Za-z0-9_.-]+$/;
const LIVE_TIER_5 = ["critical", "blocker", "p0", "sev1", "sev-1", "severity: critical", "urgent"];
const LIVE_TIER_4 = ["security", "vulnerability", "regression", "crash", "p1", "severity: high", "high priority"];
const LIVE_TIER_3 = ["bug", "defect", "performance", "perf"];
const LIVE_TIER_2 = ["feature", "enhancement", "feat"];
const LIVE_TAG_RULES = [
  ["bug", /\\b(bug|defect|regression|crash)\\b|^p[0-5][-: ]|type:\\s*bug/i],
  ["security", /\\b(security|vuln|vulnerability|cve)\\b/i],
  ["perf", /\\b(perf|performance)\\b/i],
  ["feature", /\\b(feat|feature|enhancement)\\b/i],
];

function liveDerivePriority(labels, comments) {
  const has = (words) => labels.some((l) => words.some((w) => l.includes(w)));
  const base = has(LIVE_TIER_5) ? 5 : has(LIVE_TIER_4) ? 4 : has(LIVE_TIER_3) ? 3 : has(LIVE_TIER_2) ? 2 : 1;
  return Math.min(5, base + (comments >= 8 ? 1 : 0));
}

function liveStr(v) {
  return typeof v === "string" ? v : null;
}

function liveNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function liveNormalizeIssue(item, repo) {
  const rawLabels = Array.isArray(item.labels) ? item.labels : [];
  const baseLabels = rawLabels
    .map((l) => (typeof l === "string" ? l : mcpIsObject(l) ? liveStr(l.name) : null))
    .filter((l) => l !== null && l !== "")
    .map((l) => l.toLowerCase());
  const labelSet = new Set(baseLabels);
  for (const label of baseLabels) {
    for (const [canonical, pattern] of LIVE_TAG_RULES) {
      if (pattern.test(label)) labelSet.add(canonical);
    }
  }
  const labels = [...labelSet];
  const comments = liveNum(item.comments);
  const user = mcpIsObject(item.user) ? liveStr(item.user.login) : null;
  const assignee = mcpIsObject(item.assignee) ? liveStr(item.assignee.login) : null;
  const reactions = mcpIsObject(item.reactions) ? liveNum(item.reactions.total_count) : 0;
  const author = user ?? "ghost";
  return {
    id: liveNum(item.id),
    number: liveNum(item.number),
    title: liveStr(item.title) ?? "",
    state: liveStr(item.state) ?? "open",
    labels,
    priority: liveDerivePriority(labels, comments),
    comments,
    reactions,
    user: { login: author },
    author,
    assignee,
    team: null,
    createdAt: liveStr(item.created_at) ?? "",
    updatedAt: liveStr(item.updated_at) ?? "",
    url: liveStr(item.html_url) ?? "",
    repo,
  };
}

function liveFormatThrottle(headers, status) {
  const retryAfter = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
  if (retryAfter && retryAfter.trim() !== "") {
    const secs = Number(retryAfter);
    const wait = Number.isFinite(secs) && secs >= 0 ? "retry after " + Math.ceil(secs) + " s" : "retry after " + retryAfter.trim();
    return "Live refresh throttled by GitHub (HTTP " + status + "): " + wait + ". Set HEXPIPES_OFFLINE=1 to run the embedded snapshot.";
  }
  const resetRaw = headers && typeof headers.get === "function" ? headers.get("x-ratelimit-reset") : null;
  const reset = resetRaw ? Number(resetRaw) : NaN;
  if (Number.isFinite(reset) && reset > 0) {
    return "Live refresh throttled by GitHub (HTTP " + status + "): rate limit resets at " + new Date(reset * 1000).toISOString() + ". Set HEXPIPES_OFFLINE=1 to run the embedded snapshot.";
  }
  return "Live refresh throttled by GitHub (HTTP " + status + ", anonymous limit 60 req/hr per IP). Set HEXPIPES_OFFLINE=1 to run the embedded snapshot.";
}

async function liveReadBoundedText(response, maxBytes) {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += bytes.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          return { ok: false, message: "Live refresh failed: GitHub response exceeded " + maxBytes + " byte limit." };
        }
        chunks.push(bytes);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
  }
  if (typeof response.text === "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { ok: false, message: "Live refresh failed: GitHub response exceeded " + maxBytes + " byte limit." };
    }
    return { ok: true, text };
  }
  if (typeof response.json === "function") {
    const data = await response.json();
    const text = JSON.stringify(data);
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { ok: false, message: "Live refresh failed: GitHub response exceeded " + maxBytes + " byte limit." };
    }
    return { ok: true, text };
  }
  return { ok: false, message: "Live refresh failed: unreadable GitHub response body." };
}

async function liveFetchGithubIssues(live) {
  const parts = typeof live.repo === "string" ? live.repo.split("/") : [];
  if (
    parts.length !== 2 ||
    !LIVE_REPO_SEG.test(parts[0]) ||
    !LIVE_REPO_SEG.test(parts[1]) ||
    parts[0] === "." || parts[0] === ".." || parts[1] === "." || parts[1] === ".."
  ) {
    return { ok: false, message: "Live refresh failed: invalid GitHub repository slug." };
  }
  const url =
    "https://api.github.com/repos/" +
    encodeURIComponent(parts[0]) +
    "/" +
    encodeURIComponent(parts[1]) +
    "/issues?state=open&sort=updated&direction=desc&per_page=100";
  const limit = typeof live.limit === "number" && Number.isInteger(live.limit) && live.limit >= 1 && live.limit <= 100 ? live.limit : 30;
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("timeout"));
    }, LIVE_FETCH_TIMEOUT_MS);
  });
  const exchange = (async () => {
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "hexpipes-mcp/1.0",
      },
    });
    const cancelBody = () => {
      try {
        if (response.body && typeof response.body.cancel === "function") {
          Promise.resolve(response.body.cancel()).catch(() => undefined);
        }
      } catch {}
    };
    if (response.status === 403 || response.status === 429) {
      cancelBody();
      return { ok: false, message: liveFormatThrottle(response.headers, response.status) };
    }
    if (response.status === 404) {
      cancelBody();
      return { ok: false, message: "Live refresh failed: GitHub repository " + live.repo + " not found (HTTP 404)." };
    }
    if (!response.ok) {
      cancelBody();
      return { ok: false, message: "Live refresh failed: GitHub returned HTTP " + response.status + " for " + live.repo + "." };
    }
    const read = await liveReadBoundedText(response, LIVE_MAX_BYTES);
    if (!read.ok) return read;
    let body;
    try {
      body = JSON.parse(read.text);
    } catch {
      return { ok: false, message: "Live refresh failed: GitHub returned malformed JSON for " + live.repo + "." };
    }
    if (!Array.isArray(body)) {
      return { ok: false, message: "Live refresh failed: GitHub response for " + live.repo + " is not an array." };
    }
    const records = body
      .filter(mcpIsObject)
      .filter((item) => !("pull_request" in item && item.pull_request))
      .map((item) => liveNormalizeIssue(item, live.repo))
      .slice(0, limit);
    return { ok: true, records, fetchedAt: new Date().toISOString() };
  })();
  exchange.catch(() => undefined);
  try {
    return await Promise.race([exchange, deadline]);
  } catch (error) {
    if (timedOut || controller.signal.aborted) {
      return { ok: false, message: "Live refresh timed out after 10 s for " + live.repo + ". Set HEXPIPES_OFFLINE=1 to run the embedded snapshot." };
    }
    return { ok: false, message: "Live refresh failed for " + live.repo + ": " + (error instanceof Error ? error.message : String(error)) + ". Set HEXPIPES_OFFLINE=1 to run the embedded snapshot." };
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort();
  }
}

async function mcpHandleStdioMessage(message) {
  if (
    !mcpIsObject(message) ||
    message.jsonrpc !== "2.0" ||
    !Object.prototype.hasOwnProperty.call(message, "id") ||
    !mcpIsValidId(message.id) ||
    message.method !== "tools/call" ||
    process.env.HEXPIPES_OFFLINE === "1"
  ) {
    return handleMcpMessage(message);
  }
  const liveNode = GRAPH.nodes.find((n) => n.kind === "source" && mcpIsObject(n.config) && mcpIsObject(n.config.live) && n.config.live.kind === "github-issues");
  if (!liveNode) return handleMcpMessage(message);

  // Pure request & parameter validation before any network egress.
  const checked = mcpValidateCallRequest(message.params);
  if (!checked.ok) return mcpToolError(message.id, checked.error);
  const precheck = runPipe(GRAPH, checked.args);
  if (precheck.errors.length > 0) {
    return mcpToolError(message.id, precheck.errors.map((e) => e.code + ": " + e.message).join("\\n"));
  }

  const live = liveNode.config.live;
  const refreshed = await liveFetchGithubIssues(live);
  if (!refreshed.ok) return mcpToolError(message.id, refreshed.message);

  // Build an immutable call-local graph with the refreshed records.
  const liveGraph = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((node) => {
      if (node.id === liveNode.id) {
        return { ...node, config: { ...node.config, records: refreshed.records } };
      }
      if (node.kind === "output" && mcpIsObject(node.config) && mcpIsObject(node.config.metadata) && Object.prototype.hasOwnProperty.call(node.config.metadata, "repository")) {
        return { ...node, config: { ...node.config, metadata: { ...node.config.metadata, repository: live.repo } } };
      }
      return node;
    }),
  };

  let result;
  try {
    result = runPipe(liveGraph, checked.args);
  } catch (error) {
    return mcpToolError(message.id, "Pipe execution failed: " + (error instanceof Error ? error.message : String(error)));
  }
  if (result.errors.length > 0) {
    return mcpToolError(message.id, result.errors.map((e) => e.code + ": " + e.message).join("\\n"));
  }
  const provenance = {
    mode: "live",
    provider: "github-issues",
    repository: live.repo,
    fetchedAt: refreshed.fetchedAt,
    candidateCount: refreshed.records.length,
    scope: "triage of the latest open issues on the first API page (pull requests excluded)",
  };
  return mcpResult(message.id, {
    content: [
      { type: "text", text: JSON.stringify(result.output) },
      { type: "text", text: JSON.stringify(provenance) },
    ],
  });
}
`;

// Node-only stdio transport and entry guard, emitted after the PROTOCOL block.
// Snapshot exports call sync handleMcpMessage; live exports call async mcpHandleStdioMessage.
function renderStdioSource(hasLive: boolean): string {
  const dispatch = hasLive ? "await mcpHandleStdioMessage(message)" : "handleMcpMessage(message)";
  const readySuffix = hasLive
    ? ' + (process.env.HEXPIPES_OFFLINE === "1" ? " [offline snapshot]" : " [live refresh]")'
    : "";
  return (
    (hasLive ? LIVE_GITHUB_STDIO_SOURCE + "\n" : "") +
`function mcpStartStdio(createInterface) {
  const send = (message) => {
    process.stdout.write(JSON.stringify(message) + "\\n");
  };
  const log = (text) => {
    process.stderr.write("[hexpipes] " + text + "\\n");
  };
  process.on("uncaughtException", (error) => log(error instanceof Error && error.stack ? error.stack : String(error)));
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();
  rl.on("line", (rawLine) => {
    queue = queue.then(async () => {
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
        response = ${dispatch};
      } catch (error) {
        log(error instanceof Error && error.stack ? error.stack : String(error));
        const id = mcpIsObject(message) && mcpIsValidId(message.id) ? message.id : null;
        response = mcpError(id, -32603, "Internal error");
      }
      if (response) send(response);
    });
  });
  log(GRAPH.id + " MCP server ready on stdio (tool: " + TOOL_NAME + ")"${readySuffix});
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
`
  );
}

function liveSourceOf(graph: PipeGraph): LiveGithubIssuesSource | undefined {
  const found = graph.nodes.find((n): n is SourceNode => n.kind === "source" && n.config.live !== undefined);
  return found?.config.live;
}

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
  const hasLive = liveSourceOf(graph) !== undefined;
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
    renderStdioSource(hasLive),
  ].join("\n");
}

function renderPowerMd(graph: PipeGraph, toolName: string, snippet: string): string {
  const params = paramNodes(graph);
  const live = liveSourceOf(graph);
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
    live
      ? "This Power runs the HEXPIPES pipe `" + graph.id + "` as an MCP tool with live GitHub refresh (`" + live.repo + "`, up to " + String(live.limit ?? 30) + " latest open issues on the first API page, pull requests excluded). Set `HEXPIPES_OFFLINE=1` to run the embedded snapshot deterministically."
      : "This Power runs the HEXPIPES pipe `" + graph.id + "` as a deterministic MCP tool. The same arguments always return the same output, identical to the HEXPIPES Studio preview.",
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
