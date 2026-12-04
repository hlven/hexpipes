// Replays a real MCP JSON-RPC 2.0 session against the compiled server, in the browser.
// The compiled <pipe-id>-mcp.mjs carries a browser-safe PROTOCOL block; it is
// loaded as an ES module from a Blob URL (no string-to-code evaluation) and fed
// the same messages kiro-cli sends over stdio.
import { compareOutputs, compileStandaloneMcpServer, executePipe, extractMcpSessionModule } from '@hexpipes/engine';
import type { Json, ParityReport, PipeGraph, RuntimeParams } from '@hexpipes/engine';

export const MCP_PROTOCOL_VERSION = '2025-11-25';
export const MCP_CLIENT_INFO = { name: 'kiro-cli', version: '3.8.1' } as const;

type McpSessionModule = {
  handleMcpMessage(message: unknown): unknown;
  resetMcpSession(): void;
  TOOL_NAME: string;
};

/** Turns module text into a loaded module namespace. Tests inject their own. */
export type McpModuleLoader = (moduleText: string) => Promise<unknown>;

export const loadModuleFromBlob: McpModuleLoader = async (moduleText) => {
  const url = URL.createObjectURL(new Blob([moduleText], { type: 'text/javascript' }));
  try {
    return (await import(/* @vite-ignore */ url)) as unknown;
  } finally {
    URL.revokeObjectURL(url);
  }
};

function isSessionModule(value: unknown): value is McpSessionModule {
  const mod = value as Partial<McpSessionModule> | null;
  return !!mod && typeof mod.handleMcpMessage === 'function' && typeof mod.resetMcpSession === 'function' && typeof mod.TOOL_NAME === 'string';
}

export type McpStepMethod = 'initialize' | 'notifications/initialized' | 'tools/list' | 'tools/call';

export type McpStep = {
  method: McpStepMethod;
  request: Json;
  /** `null` for the notification, which per MCP gets no reply. */
  response: Json | null;
  /** Time spent inside handleMcpMessage, in milliseconds. */
  latencyMs: number;
  ok: boolean;
  /** Plain-language check result for the step. */
  check: string;
};

export type McpSessionReport = {
  toolName: string;
  steps: McpStep[];
  /** True only when every JSON-RPC step succeeded with matching envelope, id, and parity. */
  allPassed: boolean;
  /** Parsed tool output, or null when the tool reported an error. */
  output: Json | null;
  isError: boolean;
  parity: ParityReport;
  arguments: RuntimeParams;
};

function now(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : 0;
}

function asObject(value: unknown): { [key: string]: unknown } | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { [key: string]: unknown }) : null;
}

/** JSON round-trip so responses are plain data the UI can render and compare. */
function toJson(value: unknown): Json | null {
  return value === null || value === undefined ? null : (JSON.parse(JSON.stringify(value)) as Json);
}

/**
 * Compiles `graph`, loads its MCP session module, and runs initialize,
 * notifications/initialized, tools/list, and tools/call with `args`. The tool
 * output is compared with executePipe(graph, args). Throws if the graph does
 * not compile or the module fails to load.
 */
export async function runMcpSession(
  graph: PipeGraph,
  args: RuntimeParams,
  loader: McpModuleLoader = loadModuleFromBlob,
): Promise<McpSessionReport> {
  const compiled = compileStandaloneMcpServer(graph);
  if (!compiled.ok) {
    const first = compiled.errors[0];
    throw new Error(first ? first.code + ': ' + first.message : 'Pipe does not compile');
  }
  const loaded = await loader(extractMcpSessionModule(compiled.artifact.files.standaloneServer.contents));
  if (!isSessionModule(loaded)) throw new Error('Compiled module does not export handleMcpMessage and resetMcpSession');
  const mod = loaded;
  mod.resetMcpSession();

  const send = (request: Json) => {
    const started = now();
    const response = toJson(mod.handleMcpMessage(request));
    return { response, latencyMs: now() - started };
  };

  const steps: McpStep[] = [];

  const initRequest: Json = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { ...MCP_CLIENT_INFO } },
  };
  const init = send(initRequest);
  const initEnv = asObject(init.response);
  const initValidEnv = initEnv?.jsonrpc === '2.0' && initEnv?.id === 1 && !('error' in initEnv);
  const initResult = initValidEnv ? asObject(initEnv?.result) : null;
  const agreed = initResult?.protocolVersion;
  steps.push({
    method: 'initialize',
    request: initRequest,
    ...init,
    ok: !!initResult && agreed === MCP_PROTOCOL_VERSION,
    check: initResult ? 'Protocol ' + String(agreed) + ' agreed' : 'Invalid initialize response',
  });

  const notifyRequest: Json = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const notify = send(notifyRequest);
  steps.push({
    method: 'notifications/initialized',
    request: notifyRequest,
    ...notify,
    ok: notify.response === null,
    check: notify.response === null ? 'No reply, as the spec requires' : 'Unexpected reply to a notification',
  });

  const listRequest: Json = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
  const list = send(listRequest);
  const listEnv = asObject(list.response);
  const listValidEnv = listEnv?.jsonrpc === '2.0' && listEnv?.id === 2 && !('error' in listEnv);
  const tools = listValidEnv ? asObject(listEnv?.result)?.tools : undefined;
  const tool = Array.isArray(tools) ? asObject(tools[0]) : null;
  steps.push({
    method: 'tools/list',
    request: listRequest,
    ...list,
    ok: !!listValidEnv && tool?.name === mod.TOOL_NAME && !!asObject(tool?.inputSchema),
    check: tool ? 'Tool ' + String(tool.name) + ' with inputSchema' : 'Invalid tools/list response',
  });

  const callRequest: Json = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: mod.TOOL_NAME, arguments: { ...args } } };
  const call = send(callRequest);
  const callEnv = asObject(call.response);
  const callValidEnv = callEnv?.jsonrpc === '2.0' && callEnv?.id === 3 && !('error' in callEnv);
  const callResult = callValidEnv ? asObject(callEnv?.result) : null;
  const isError = callResult?.isError === true || !callResult;
  const content = Array.isArray(callResult?.content) ? asObject(callResult.content[0]) : null;
  const text = typeof content?.text === 'string' ? content.text : '';
  let output: Json | null = null;
  let parseFailed = false;
  if (!isError) {
    try {
      output = JSON.parse(text) as Json;
    } catch {
      parseFailed = true;
      output = null;
    }
  }

  const expected = executePipe(graph, args);
  const expectedError = expected.errors.length > 0;
  const parity: ParityReport = !callValidEnv
    ? { parity: false, firstDifferingPath: '/jsonrpc' }
    : parseFailed
      ? { parity: false, firstDifferingPath: '/content/0/text' }
      : isError !== expectedError
        ? { parity: false, firstDifferingPath: '/isError' }
        : isError
          ? compareOutputs(null, null)
          : compareOutputs(expected.output, output);
  steps.push({
    method: 'tools/call',
    request: callRequest,
    ...call,
    ok: callValidEnv && !isError && !parseFailed && parity.parity,
    check: !callValidEnv
      ? 'Invalid JSON-RPC response envelope'
      : parseFailed
        ? 'Tool response text is not valid JSON'
        : isError
          ? 'Tool returned isError: ' + text
          : parity.parity
            ? 'Output matches executePipe'
            : 'Output differs at ' + parity.firstDifferingPath,
  });

  const allPassed = steps.every((s) => s.ok);
  return { toolName: mod.TOOL_NAME, steps, allPassed, output, isError, parity, arguments: { ...args } };
}

export type ContextSavings = {
  sourceBytes: number;
  outputBytes: number;
  /** Percentage of payload bytes removed, rounded to an integer. Negative when the output is larger. */
  reductionPct: number;
  estSourceTokens: number;
  estOutputTokens: number;
};

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Raw source payload (every source node's records, JSON-encoded) versus the
 * JSON the MCP tool returns. Token counts are rough estimates at ~4 bytes per token.
 */
export function computeContextSavings(graph: PipeGraph, output: Json | null): ContextSavings {
  let sourceBytes = 0;
  for (const node of graph.nodes) {
    if (node.kind === 'source') sourceBytes += utf8Bytes(JSON.stringify(node.config.records));
  }
  const outputBytes = utf8Bytes(JSON.stringify(output));
  const reductionPct = sourceBytes > 0 ? Math.round((1 - outputBytes / sourceBytes) * 100) : 0;
  return {
    sourceBytes,
    outputBytes,
    reductionPct,
    estSourceTokens: Math.ceil(sourceBytes / 4),
    estOutputTokens: Math.ceil(outputBytes / 4),
  };
}
