# Design Document

## Overview

HEXPIPES is a monorepo that resurrects Yahoo! Pipes as a deterministic dataflow studio and MCP server compiler. The design centers on a single isomorphic runtime, `@hexpipes/engine`, that every other unit calls. The browser Studio (`apps/web`), the workspace MCP server (`packages/mcp-server`), and every exported standalone `.mjs` server all execute pipes through byte-identical runner semantics. That shared runner is the mechanism behind the product's core promise: the output a user sees in the browser X-Ray Inspector equals, record for record, the output `kiro-cli` receives from the compiled MCP tool.

The engine is pure: no `eval`, no `new Function`, no network, file-system, or timer side effects in operator evaluation. Graph validation runs before any node executes and reports structured errors, including cycle errors that name the exact loop of node ids. Execution is deterministic through Kahn's topological sort with a lexicographic tie-break on `node.id`, so permuting the serialized `nodes[]` or `edges[]` arrays never changes the result.

This document specifies the engine's data model and algorithms, the two MCP surfaces (exported standalone and workspace SDK server), the correctness properties that `fast-check` will verify, the Studio component architecture, and the error-handling and testing strategy.

### Design Goals

| Goal | Mechanism |
| --- | --- |
| Bit-for-bit browser↔MCP parity | One runner source string shared by in-process execution and codegen |
| Determinism | Kahn + lexicographic tie-break; pure operators; no wall-clock in comparisons |
| Safety | Structured operators only; guarded `RegExp`; source scan test for `eval`/`new Function` |
| Zero-install exports | Standalone `.mjs` uses only `node:` built-ins |
| Full observability | Per-node and per-edge traces captured during the single execution pass |

### Package Responsibilities

```mermaid
graph TD
  subgraph engine["@hexpipes/engine (isomorphic, pure)"]
    V[validateGraph]
    T[topoSort Kahn]
    X[executePipe]
    S[serialize / deserialize]
    D[deriveInputSchema]
    C[compileStandaloneMcpServer]
    R[RUNNER_SOURCE string]
  end
  Web[apps/web Studio] --> X
  Web --> C
  Web --> S
  MCP[packages/mcp-server SDK] --> X
  MCP --> V
  MCP --> C
  Standalone["exported &lt;id&gt;-mcp.mjs"] -. embeds .-> R
  C -. emits .-> R
  X -. uses .-> R
```

## Architecture

### Layered engine modules

```
packages/engine/src/
  types.ts          PipeGraph, PipeNode union, PipeEdge, Predicate, results, errors
  paths.ts          getFieldPath / setFieldPath (dot + numeric index resolution)
  validate.ts       validateGraph -> ValidationError[]
  topo.ts           kahnSort (deterministic) + detectCycle (path extraction)
  predicate.ts      evaluatePredicate, the 12 operators, guarded regex cache
  operators/        filter, transform, dedupe, sort, group, union, output
  interpolate.ts    resolveParamRefs ({{name}} literal substitution)
  runner.ts         runPipe(graph, params) -> { output, traces }  (PURE CORE)
  runner.source.ts  RUNNER_SOURCE: string  (build-generated embeddable copy of runner)
  execute.ts        executePipe wraps runPipe and attaches durationMs timing
  schema.ts         deriveInputSchema
  serialize.ts      serializePipe / deserializePipe
  compile.ts        compileStandaloneMcpServer -> CompiledMcpArtifact
  parity.ts         parityCheck(graph, params)
  index.ts          public exports
```

The critical separation is `runner.ts` (the pure evaluation core) versus `execute.ts` (the host wrapper that adds monotonic timing). The runner takes no clock and performs no I/O, which is exactly why its source can be stringified and embedded in an exported `.mjs` file and still produce identical output. `execute.ts` layers `durationMs` on top, and `durationMs` is explicitly excluded from every determinism and parity comparison (Requirement 5.9).

### Execution pipeline

```mermaid
sequenceDiagram
  participant Caller
  participant executePipe
  participant validateGraph
  participant kahnSort
  participant runPipe
  Caller->>executePipe: (graph, runtimeParams)
  executePipe->>validateGraph: structural + cycle checks
  alt errors present
    validateGraph-->>executePipe: ValidationError[]
    executePipe-->>Caller: { output: null, errors, empty traces }
  else valid
    executePipe->>kahnSort: deterministic order
    kahnSort-->>executePipe: order: string[]
    executePipe->>runPipe: evaluate nodes in order (timed per node)
    runPipe-->>executePipe: output + nodeTraces + edgeTraces
    executePipe-->>Caller: ExecutionResult
  end
```

## Components and Interfaces

### Core graph types

```typescript
export type PipeGraph = {
  version: 1;
  id: string;
  name: string;
  description: string;
  nodes: PipeNode[];
  edges: PipeEdge[];
};

export type NodeKind =
  | "source" | "param" | "filter" | "transform"
  | "dedupe" | "sort" | "group" | "union" | "output";

export type CanvasPosition = { x: number; y: number };

export type PipeEdge = {
  id: string;
  source: string; // source node id
  target: string; // target node id
};

/** A JSON object value flowing through the graph. */
export type Record = { [key: string]: Json };
export type Json =
  | null | boolean | number | string
  | Json[] | { [key: string]: Json };
export type RecordStream = Record[];
```

### PipeNode discriminated union

`PipeNode` is discriminated on `kind`; each variant carries a `config` whose shape is fixed by the kind. A common base supplies `id` and optional `position`.

```typescript
type NodeBase = { id: string; position?: CanvasPosition };

export type PipeNode =
  | SourceNode | ParamNode | FilterNode | TransformNode
  | DedupeNode | SortNode | GroupNode | UnionNode | OutputNode;

export type SourceNode = NodeBase & {
  kind: "source";
  config: { records: Record[] };
};

export type ParamType = "string" | "number" | "boolean";
export type ParamNode = NodeBase & {
  kind: "param";
  config: {
    name: string;
    type: ParamType;
    default: string | number | boolean;
    description: string;
    enum?: (string | number | boolean)[];
  };
};

export type Combinator = "and" | "or";
export type FilterNode = NodeBase & {
  kind: "filter";
  config: { combinator: Combinator; predicates: Predicate[] };
};

export type TransformOp =
  | { op: "pick"; fields: string[] }
  | { op: "omit"; fields: string[] }
  | { op: "rename"; from: string; to: string }
  | { op: "template"; target: string; template: string }
  | { op: "math"; target: string; expr: MathExpr }
  | { op: "lowercase"; field: string }
  | { op: "uppercase"; field: string }
  | { op: "coalesce"; target: string; sources: string[] }
  | { op: "parseNumber"; field: string };

export type MathOp =
  | "add" | "sub" | "mul" | "div" | "mod"
  | "round" | "floor" | "ceil" | "abs" | "min" | "max";
/** Structured math tree; operands are field paths, literals, or nested exprs. */
export type MathOperand =
  | { kind: "field"; path: string }
  | { kind: "literal"; value: number }
  | { kind: "expr"; expr: MathExpr };
export type MathExpr = { op: MathOp; operands: MathOperand[] };

export type TransformNode = NodeBase & {
  kind: "transform";
  config: { operations: TransformOp[] };
};

export type DedupeNode = NodeBase & {
  kind: "dedupe";
  config: { field: string; keep: "first" | "last" };
};

export type SortNode = NodeBase & {
  kind: "sort";
  config: { field: string; direction: "asc" | "desc"; limit?: number };
};

export type AggKind =
  | "count" | "sum" | "avg" | "min" | "max" | "first" | "collect";
export type Aggregation = {
  as: string;        // output field name
  kind: AggKind;
  field?: string;    // required for sum/avg/min/max/first/collect; ignored for count
};
export type GroupNode = NodeBase & {
  kind: "group";
  config: { by: string; aggregations: Aggregation[] };
};

export type UnionNode = NodeBase & {
  kind: "union";
  config: Record extends never ? never : {}; // no config fields; ordering is by edge id
};

export type OutputShape = "records" | "summary";
export type OutputNode = NodeBase & {
  kind: "output";
  config: {
    name: string;
    shape: OutputShape;
    metadata?: { [key: string]: Json };
  };
};
```

### Predicate type

```typescript
export type PredicateOp =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
  | "contains" | "not_contains" | "regex"
  | "in" | "exists" | "not_exists";

export type Predicate = {
  field: string;        // Field_Path
  op: PredicateOp;
  value?: Json;         // required for all ops except exists / not_exists
};
```

### Execution result, traces

```typescript
export const SAMPLE_SIZE = 5 as const;

export type ExecutionResult = {
  output: Json | null;
  order: string[];              // executed topological order of node ids
  nodeTraces: { [nodeId: string]: NodeTrace };
  edgeTraces: { [edgeId: string]: EdgeTrace };
  errors: ValidationError[];
};

export type NodeTrace = {
  nodeId: string;
  inCount: number;
  outCount: number;
  droppedCount: number;         // max(0, inCount - outCount)
  durationMs: number;           // excluded from determinism/parity comparisons
  sampleIn: Record[];           // first SAMPLE_SIZE input records
  sampleOut: Record[];          // first SAMPLE_SIZE output records
  records: Record[];            // full output record stream
};

export type EdgeTrace = {
  edgeId: string;
  recordCount: number;
  records: Record[];
};
```

### Structured errors

```typescript
export type ValidationErrorCode =
  | "UNKNOWN_NODE_KIND" | "DUPLICATE_NODE_ID" | "DUPLICATE_EDGE_ID"
  | "DANGLING_EDGE" | "OUTPUT_COUNT" | "INVALID_INPUT_PORT"
  | "INPUT_ARITY" | "INVALID_CONFIG" | "CYCLE_DETECTED"
  | "INVALID_REGEX" | "DUPLICATE_PARAM_NAME" | "UNKNOWN_PARAM"
  | "PARAM_TYPE_MISMATCH" | "PARAM_ENUM_MISMATCH"
  | "NODE_RUNTIME_ERROR";

export type ValidationError = {
  code: ValidationErrorCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
  cyclePath?: string[];   // set only for CYCLE_DETECTED; closed: first === last
};

export type CycleError = ValidationError & {
  code: "CYCLE_DETECTED";
  cyclePath: string[];
};

/** Serializer errors are distinct from graph validation errors. */
export type SerializeError =
  | { code: "PARSE_ERROR"; message: string }
  | { code: "UNSUPPORTED_VERSION"; message: string; found: unknown };

export type DeserializeResult =
  | { ok: true; graph: PipeGraph }
  | { ok: false; error: SerializeError };
```

### Compiled artifact

```typescript
export type CompiledMcpArtifact = {
  /** Keyed by filename for deterministic, byte-stable emission. */
  files: {
    standaloneServer: { name: string; contents: string }; // <pipe-id>-mcp.mjs
    pipeJson: { name: string; contents: string };         // <pipe-id>.hexpipe.json
    kiroMcpSnippet: { name: string; contents: string };   // .kiro/settings/mcp.json
    powerMd: { name: string; contents: string };          // power/POWER.md
    powerMcpJson: { name: string; contents: string };     // power/mcp.json
  };
  /** Ordered manifest the Studio uses to build the downloadable zip. */
  zipManifest: { path: string; contents: string }[];
  inputSchema: JsonSchemaObject;
  toolName: string;
};

export type CompileResult =
  | { ok: true; artifact: CompiledMcpArtifact }
  | { ok: false; errors: ValidationError[] };

export type JsonSchemaObject = {
  type: "object";
  properties: { [name: string]: JsonSchemaProperty };
  additionalProperties: false;
};
export type JsonSchemaProperty = {
  type: ParamType;
  default: string | number | boolean;
  description: string;
  enum?: (string | number | boolean)[];
};
```

### Public engine API

```typescript
export function validateGraph(graph: PipeGraph): ValidationError[];
export function kahnSort(graph: PipeGraph): string[];            // valid graphs only
export function executePipe(graph: PipeGraph, params?: RuntimeParams): ExecutionResult;
export function serializePipe(graph: PipeGraph): string;
export function deserializePipe(text: string): DeserializeResult;
export function deriveInputSchema(graph: PipeGraph): JsonSchemaObject;
export function compileStandaloneMcpServer(graph: PipeGraph): CompileResult;
export function parityCheck(graph: PipeGraph, params?: RuntimeParams): ParityReport;

export type RuntimeParams = { [name: string]: string | number | boolean };
export type ParityReport =
  | { parity: true; outputHash: string }
  | { parity: false; firstDifferingPath: string };
```

## Data Models

### Field path resolution

`getFieldPath(record, "labels.0.name")` splits on `.`, walking objects by key and arrays by numeric index. A missing segment yields `undefined` (distinct from a stored `null`). `setFieldPath` creates intermediate objects as needed and is used by `transform` writes. Both functions are pure and never mutate their input; writers operate on a shallow structural clone of the record.

### Topological ordering (Kahn with lexicographic tie-break)

```typescript
function kahnSort(graph: PipeGraph): string[] {
  const indegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of graph.nodes) { indegree.set(n.id, 0); adj.set(n.id, []); }
  for (const e of graph.edges) {
    adj.get(e.source)!.push(e.target);
    indegree.set(e.target, indegree.get(e.target)! + 1);
  }
  // Deterministic ready set: a min-heap / sorted array keyed by node id.
  const ready: string[] = [...indegree.entries()]
    .filter(([, d]) => d === 0).map(([id]) => id).sort();
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;          // lexicographically smallest ready id
    order.push(id);
    for (const next of [...adj.get(id)!].sort()) {
      const d = indegree.get(next)! - 1;
      indegree.set(next, d);
      if (d === 0) insertSorted(ready, next); // keep `ready` lexicographically sorted
    }
  }
  return order; // length === nodes.length iff acyclic
}
```

Because the ready set is always drained smallest-id-first, the order is a pure function of the set of nodes and edges, independent of their array positions. This is the backbone of permutation invariance (Requirement 4.3).

### Cycle detection and canonical path extraction

Validation first runs structural checks, then cycle detection. Detection uses an iterative DFS with three-color marking (white/gray/black). When a gray node is revisited, the back-edge closes a cycle; the path is recovered from the DFS stack between the two occurrences and closed by repeating the entry node.

To guarantee the same cycle is reported regardless of `nodes[]`/`edges[]` ordering (Requirement 3.5), detection is made canonical:

1. Enumerate the node ids in lexicographic order and start DFS from each unvisited node, visiting neighbors in lexicographic order.
2. Every closed cycle found is normalized by rotating it so the lexicographically smallest node id is first, then recording the rotated sequence plus the repeated head.
3. Among all cycles discovered, choose the one whose normalized id sequence is smallest by lexicographic list comparison.

```typescript
type Cycle = string[]; // closed: first === last, e.g. ["a","b","a"]

function detectCycle(graph: PipeGraph): Cycle | null {
  // self-loops first: any edge with source === target is the cycle [x, x]
  const selfLoops = graph.edges
    .filter(e => e.source === e.target).map(e => e.source).sort();
  if (selfLoops.length) return [selfLoops[0], selfLoops[0]];
  // iterative three-color DFS over lexicographically sorted adjacency,
  // collecting every elementary cycle's normalized form, then pick the min.
  // (Tarjan SCC is used to bound the search to nontrivial components first.)
  return pickCanonical(collectCycles(graph));
}
```

The reported `CycleError` sets `cyclePath` to the canonical closed path and `message` to `Cycle detected: a -> b -> a` joined from that path. Property P3 verifies, for a generated DAG plus one injected back-edge, that `cyclePath` is closed and every consecutive pair corresponds to a real edge.

### Safe predicate and expression evaluation

No user text is ever compiled as code. Every operator is a structured value interpreted by a fixed dispatcher.

```typescript
function evaluatePredicate(rec: Record, p: Predicate, regex: RegexCache): boolean {
  const v = getFieldPath(rec, p.field);
  switch (p.op) {
    case "eq":  return deepEqual(v, p.value);
    case "neq": return !deepEqual(v, p.value);
    case "gt":  return cmp(v, p.value) > 0;
    case "gte": return cmp(v, p.value) >= 0;
    case "lt":  return cmp(v, p.value) < 0;
    case "lte": return cmp(v, p.value) <= 0;
    case "contains":     return asString(v).includes(asString(p.value));
    case "not_contains": return !asString(v).includes(asString(p.value));
    case "regex":        return regex.get(p.value as string).test(asString(v));
    case "in":           return Array.isArray(p.value) && p.value.some(x => deepEqual(x, v));
    case "exists":       return v !== undefined;
    case "not_exists":   return v === undefined;
  }
}
```

**Guarded regex.** Patterns are validated during `validateGraph`: a pattern longer than 256 characters (Requirement 8.4) or one that throws inside `new RegExp(pattern)` (Requirement 8.3) yields an `INVALID_REGEX` error with the engine message, and the node never executes. At execution time a `RegexCache` returns the already-compiled, pre-validated `RegExp`, so evaluation never throws on bad syntax.

**Transforms.** `template` substitutes `{{field.path}}` tokens with `getFieldPath` values rendered as strings; it is literal substitution with no code evaluation. `math` walks the `MathExpr` tree with a switch over the eleven structured ops; division by zero or a non-numeric operand writes `null` to the target field (Requirement 8.7). `coalesce` returns the first source path whose value is neither `undefined` nor `null`. `parseNumber` writes `Number(value)` or `null` when not finite.

**Parameter interpolation.** `resolveParamRefs` walks node config string values. A value that is exactly one `{{name}}` token is replaced by the typed parameter value (string/number/boolean preserved, Requirement 7.1). A token embedded in surrounding text yields the string form substituted in place (7.2). Substitution is literal; the result is never evaluated as code (7.5). An unknown `{{name}}` with no matching `ParamNode` produces `UNKNOWN_PARAM` during validation (7.4).

### Operator semantics summary

| Node | Output rule | Trace note |
| --- | --- | --- |
| `source` | emits `config.records` in stored order | `inCount = 0`, `outCount = records.length` |
| `param` | resolves value from `RuntimeParams` or `default` | type/enum checked → `PARAM_*` errors |
| `filter` | input-order records passing predicates under combinator | `inCount = outCount + droppedCount` |
| `transform` | one output per input, ops applied in declared order | `inCount === outCount` |
| `dedupe` | one record per distinct `field` value, keep first/last | idempotent; `outCount <= inCount` |
| `sort` | stable sort by field+direction, missing values last, optional `limit` | `outCount = min(inCount, limit?)` |
| `group` | one record per key with aggregations, key-first-appearance order | `sum(count) === inCount` |
| `union` | concatenation ordered by ascending incoming edge id | `outCount = sum of inputs` |
| `output` | `records` shape = stream; `summary` shape = `{ summary, records }` | terminal; sets `ExecutionResult.output` |

### Serialization

`serializePipe` returns `JSON.stringify(graph, null, 2)` with keys emitted in a fixed order (`version`, `id`, `name`, `description`, `nodes`, `edges`, and within nodes `id`, `kind`, `config`, `position`) so output is stable. `deserializePipe` parses, returns `PARSE_ERROR` on invalid JSON (2.3), returns `UNSUPPORTED_VERSION` when `version !== 1` (2.4), and otherwise returns the graph. Round-trip equivalence (2.5) and execution round-trip (2.6) are property-verified.

### MCP input schema derivation

`deriveInputSchema` scans `ParamNode`s, emits `type: "object"`, `additionalProperties: false`, and one property per param keyed by `name` with `type`, `default`, `description`, and optional `enum`. Property keys are emitted in lexicographic order of parameter name (9.4). Zero params yields `{ "type": "object", "properties": {}, "additionalProperties": false }` (9.5).

## CRITICAL ARCHITECTURAL INSIGHT: One Runner, Two Homes

The product promises that the browser preview and the live `kiro-cli` MCP tool return identical output. The design guarantees this not by testing two implementations against each other, but by shipping **one** implementation to both places.

### The shared runner source

`packages/engine/src/runner.ts` contains `runPipe(graph, params)`, the entire pure evaluation core: field-path resolution, the twelve predicate operators, all nine operator nodes, guarded regex, math, and parameter interpolation. It imports nothing with side effects and takes no clock.

A build step converts `runner.ts` (and its pure dependencies) into a single string constant:

```typescript
// runner.source.ts — generated by scripts/bundle-runner.ts during build
export const RUNNER_SOURCE: string = /* bundled, tree-shaken source of runPipe + deps */;
```

Both consumers use the same bytes:

- **In-process execution** (`executePipe`) imports `runPipe` directly and wraps it with per-node `performance.now()` timing.
- **Codegen** (`compileStandaloneMcpServer`) interpolates `RUNNER_SOURCE` verbatim into the exported `.mjs`.

Because the exported file embeds the identical runner text that the browser executes, parity is structural, not coincidental. The only code the browser runs that the `.mjs` does not is the timing wrapper, and `durationMs` is excluded from all comparisons (5.9). Codegen is a pure string template, so compiling the same graph twice yields byte-identical files (Requirement 11.4, property P10).

### Exported standalone server template

The generated `<pipe-id>-mcp.mjs` is a complete MCP stdio server using only Node built-ins. It needs no `npm install` and runs on Node 18+.

```javascript
#!/usr/bin/env node
// <pipe-id>-mcp.mjs — generated by @hexpipes/engine. Zero dependencies.
import { createInterface } from "node:readline";

// ---- embedded pipe graph ----
const GRAPH = /* JSON.stringify(graph) injected here */;
const TOOL_NAME = /* derived from graph.id */;
const INPUT_SCHEMA = /* deriveInputSchema(graph) injected here */;

// ---- embedded pure runner (RUNNER_SOURCE, identical to browser) ----
/* function runPipe(graph, params) { ... } and all pure helpers */

const PROTOCOL_VERSION = "2024-11-05";
function reply(id, result) { send({ jsonrpc: "2.0", id, result }); }
function fail(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }); }
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); }
  catch { return fail(null, -32700, "Parse error"); }     // 10.11, keeps reading

  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: GRAPH.id, version: "1.0.0" },
      });                                                   // 10.5
    case "notifications/initialized":
      return;                                               // 10.6, no response
    case "ping":
      return reply(id, {});                                 // 10.9
    case "tools/list":
      return reply(id, { tools: [{
        name: TOOL_NAME, description: GRAPH.description, inputSchema: INPUT_SCHEMA,
      }] });                                                // 10.7
    case "tools/call": {
      const args = params?.arguments ?? {};
      if (params?.name !== TOOL_NAME) {
        return reply(id, { isError: true, content: [{ type: "text",
          text: `Unknown tool: ${params?.name}` }] });      // 10.12
      }
      const res = runPipe(GRAPH, args);                     // identical to browser
      if (res.error) {
        return reply(id, { isError: true,
          content: [{ type: "text", text: res.error.message }] }); // 10.12
      }
      return reply(id, { content: [{ type: "text",
        text: JSON.stringify(res.output) }] });             // 10.8
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`); // 10.10
  }
});
// Diagnostics go to stderr only; stdout carries JSON-RPC exclusively (10.13).
process.on("uncaughtException", (e) => process.stderr.write(String(e) + "\n"));
```

The companion artifacts the compiler emits alongside the server:

- `.kiro/settings/mcp.json` snippet: `{ "mcpServers": { "<pipe-id>": { "command": "node", "args": ["<pipe-id>-mcp.mjs"] } } }` (11.1).
- `power/POWER.md`: pipe name, description, tool name, a parameter table derived from the `ParamNode`s, and an example `kiro-cli` invocation (11.2).
- `power/mcp.json`: registers the standalone server with the same command and args as the snippet (11.3).
- Zip manifest ordering: `<pipe-id>-mcp.mjs`, `<pipe-id>.hexpipe.json`, `.kiro/settings/mcp.json`, `power/POWER.md`, `power/mcp.json` (matches Requirement 19.4).

### Workspace MCP server (`@hexpipes/mcp-server`)

In contrast to the dependency-free export, the in-repo server uses the official `@modelcontextprotocol/sdk` and `zod` for input validation, executing every pipe through `@hexpipes/engine`. It serves the four preset `.hexpipe.json` files in `packages/mcp-server/pipes` and exposes five tools.

```mermaid
graph LR
  CLI[kiro-cli] -- stdio --> SDK[McpServer @modelcontextprotocol/sdk]
  SDK --> Engine[@hexpipes/engine]
  SDK --> Pipes[(packages/mcp-server/pipes/*.hexpipe.json)]
```

| Tool | Input (zod) | Output |
| --- | --- | --- |
| `list_pipes` | `{}` | array of `{ id, name, description, paramNames[] }` sorted by `id` (13.3) |
| `inspect_pipe` | `{ id: string }` | `{ nodes, edges, order, inputSchema }` (13.4) |
| `run_pipe` | `{ id: string, params?: Record<string, string\|number\|boolean> }` | `{ output, nodeSummary: { nodeId, inCount, outCount, droppedCount }[] }` (13.5) |
| `validate_pipe` | `{ id?: string, graph?: PipeGraph }` | `ValidationError[]` from the validator (13.6) |
| `compile_pipe_to_mcp` | `{ id: string }` | `CompiledMcpArtifact.files` contents (13.7) |

Safety rules: an `id` matching no file returns `{ isError: true }` listing available ids (13.8); an `id` containing a path separator or `..` is rejected before any file-system access (13.9). Pipe ids are resolved only against a whitelist built from `readdir` of the pipes directory.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties are implemented in `packages/engine/tests/pbt.test.ts` with `fast-check`, each running at least 100 iterations with a reported seed on failure. The generator strategy for each is noted.

### Property 1: Permutation invariance and repeat determinism

*For all* valid Pipe_Graphs, all permutations of `nodes[]` and `edges[]`, and all valid Runtime_Params, `executePipe` returns an `output` and `order` Deep_Equal to the result on the unpermuted graph; and two consecutive calls on the same graph return Deep_Equal `output`.

**Validates: Requirements 4.3, 4.4**

Generator: build a valid DAG with a `genValidGraph` arbitrary (source/param roots, a random acyclic chain of operators, exactly one output), then `fc.shuffle` both arrays.

### Property 2: Cycle detection soundness

*For all* generated acyclic Pipe_Graphs, `validateGraph` returns zero errors with code `CYCLE_DETECTED`.

**Validates: Requirements 3.7**

Generator: `genDag` emits edges only from an earlier to a later position in a random topological permutation, guaranteeing acyclicity by construction.

### Property 3: Cycle detection completeness with exact closed path

*For all* generated acyclic Pipe_Graphs with one injected back-edge (from a later to an earlier node in the topological order), `validateGraph` returns a `CYCLE_DETECTED` error whose `cyclePath` is closed (first id equals last id) and where each consecutive pair of ids is connected by an Edge in the modified graph.

**Validates: Requirements 3.8, 3.1, 3.2, 3.3**

Generator: take a `genDag`, pick two nodes `u` (later) and `v` (earlier), add edge `u -> v`, then verify the returned path against the edge set.

### Property 4: Filter conservation and monotonicity

*For all* Record_Streams and filter configs, the filter Node_Trace satisfies `inCount === outCount + droppedCount` and `outCount <= inCount`.

**Validates: Requirements 5.4, 8.19**

Generator: random record arrays plus random predicate lists over observed field paths and combinators.

### Property 5: Dedupe idempotence and monotonicity

*For all* Record_Streams and dedupe configs, applying dedupe twice is Deep_Equal to applying it once, and the output length is `<=` the input length.

**Validates: Requirements 8.9, 8.19**

Generator: random records with a repeated key field; random `keep` of `first`/`last`.

### Property 6: Sort preservation, ordering, and limit

*For all* Record_Streams and sort configs, sort output without a `limit` is a permutation (same multiset) of the input and is pairwise monotonic by the sort key with missing values last; with `limit = k`, output length equals `min(inputLength, k)`.

**Validates: Requirements 8.10, 8.11, 8.12**

Generator: random records with a sortable field of mixed present/missing values; random direction; optional non-negative integer `limit`.

### Property 7: Group and union conservation

*For all* Record_Streams, the `count` aggregations of a group node sum to the input record count; and *for all* pairs of Record_Streams A and B, union output length equals `A.length + B.length`.

**Validates: Requirements 8.14, 8.16**

Generator: random records with a grouping key; two independent random streams for union with deterministic incoming edge ids.

### Property 8: Serialization round-trip and execution equivalence

*For all* valid Pipe_Graphs and valid Runtime_Params, `deserializePipe(serializePipe(graph))` yields a graph Deep_Equal to `graph`, and executing that round-tripped graph yields an `output` Deep_Equal to executing the original.

**Validates: Requirements 2.5, 2.6**

Generator: `genValidGraph` plus a matching `genParams` keyed off the graph's param nodes.

### Property 9: Input schema soundness

*For all* generated Pipe_Graphs, every Param_Node appears in the derived `inputSchema.properties` keyed by its `name` with matching `type`, `default`, and `enum`, the schema has `additionalProperties: false`, and property keys are in lexicographic order.

**Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.6**

Generator: graphs with a random set of uniquely named param nodes across the three types, some with enums.

### Property 10: Codegen determinism

*For all* valid Pipe_Graphs, compiling the same graph twice produces byte-identical `CompiledMcpArtifact` files.

**Validates: Requirements 11.4**

Generator: `genValidGraph`; compare every emitted file's contents for byte equality.

### Property 11: Browser-to-MCP output parity

*For all* valid generated Pipe_Graphs and valid Runtime_Params, evaluating the compiled standalone runner in Node is Deep_Equal to `executePipe(graph, params).output`.

**Validates: Requirements 12.1, 12.2**

Generator: `genValidGraph` plus `genParams`; load the compiled runner as a module (via a data-URL module import in the test), call it, and compare. The same comparison backs the workspace server's `run_pipe` parity.

## Error Handling

### Validation-time errors

`validateGraph` collects all structural errors in a single pass and returns them as a `ValidationError[]`, ordered by a stable rule sequence (kind check → duplicate ids → dangling edges → output count → input ports → input arity → config schema → param names → regex → cycle). Cycle detection runs last among structural checks but its result is returned before any node executes (3.1). The Studio renders each offending node or edge in the cinnabar error color and lists messages in the X-Ray Inspector (15.7).

### Execution-time errors

`executePipe` returns, it never throws:

- **Cycle present**: `{ output: null, errors: [CycleError], nodeTraces: {}, edgeTraces: {} }` (3.6).
- **Param type/enum mismatch**: `PARAM_TYPE_MISMATCH` or `PARAM_ENUM_MISMATCH` naming the parameter, `output: null` (6.5, 6.6).
- **Operator throws**: caught and converted to `NODE_RUNTIME_ERROR` with the failing `nodeId` and message, `output: null`, preserving the `nodeTraces` of nodes that completed before the failure (4.8).
- **Math divide-by-zero / non-numeric**: not an error; writes `null` to the target field (8.7).

### Serializer errors

`deserializePipe` returns a discriminated `DeserializeResult`; `PARSE_ERROR` carries the parser message, `UNSUPPORTED_VERSION` carries the found version. Callers in the Studio surface these beside the import control (18.6).

### MCP error mapping

| Condition | Standalone server | Workspace server |
| --- | --- | --- |
| Invalid JSON line | JSON-RPC `-32700`, keep reading (10.11) | SDK transport handles framing |
| Unknown method | JSON-RPC `-32601` (10.10) | SDK returns method-not-found |
| Unknown tool / bad args | tool result `isError: true` (10.12) | `isError: true` with message |
| Unknown pipe id | n/a (single pipe) | `isError: true` listing ids (13.8) |
| Path traversal in id | n/a | reject pre-FS access (13.9) |

### Studio runtime errors

Import of a non-JSON or array-less file shows an error naming the file and leaves records unchanged (18.3). A live HN Algolia fetch that fails or exceeds 10 seconds shows the failure, keeps bundled sample records, and turns the toggle off (18.5). A proposed connection that would form a cycle is rejected with the `Cycle detected: ...` message and no edge is added (15.4).

## Testing Strategy

### Dual approach

The engine is a pure-function core with large structured input spaces, so property-based testing is the primary correctness tool, complemented by example-based unit tests for specific error codes and edge cases. PBT is appropriate here: validation, sorting, grouping, serialization, schema derivation, and codegen are all pure functions with universal invariants.

### Property-based tests (`fast-check`)

- Location: `packages/engine/tests/pbt.test.ts`.
- Library: `fast-check` (already a dev dependency).
- Each of Properties P1–P11 is implemented by a single property test.
- Minimum 100 runs per property; on failure the seed and shrunk counterexample are reported (fast-check default) and must be logged.
- Each test is tagged with a comment: **Feature: hexpipes-core, Property {n}: {property text}**.
- Shared arbitraries live in `packages/engine/tests/arbitraries.ts`: `genDag`, `genValidGraph`, `genParams`, `genRecords`, `genPredicate`.

Coverage of the steering-mandated and requirement-flagged clauses:

| Requirement clause | Property |
| --- | --- |
| 2.5, 2.6 | P8 |
| 3.7 | P2 |
| 3.8 | P3 |
| 4.3 | P1 |
| 5.4 | P4 |
| 8.9 | P5 |
| 8.11, 8.12 | P6 |
| 8.14, 8.16 | P7 |
| 8.19 | P4, P5 |
| 9.6 | P9 |
| 11.4 | P10 |
| 12.1 | P11 |

### Example-based unit tests (`vitest`)

- Validator error codes 1.3–1.11, 6.2, 6.7, 7.4, 8.3, 8.4 with hand-written malformed graphs (one representative per code).
- Operator edge cases: math divide-by-zero → `null`; sort missing-value placement; dedupe `first` vs `last`; template token substitution; coalesce fallthrough.
- Serializer `PARSE_ERROR` and `UNSUPPORTED_VERSION`.
- Standalone server protocol: spawn `node <id>-mcp.mjs`, send `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`, an unknown method, and a malformed line; assert each response (10.5–10.13). These are integration tests with 1–3 examples, not properties.

### Workspace MCP server tests

Spawn the SDK server and exercise `list_pipes`, `inspect_pipe`, `run_pipe`, `validate_pipe`, and `compile_pipe_to_mcp` against the four preset files, including the unknown-id and path-traversal rejection cases (13.8, 13.9). The `run_pipe` output is compared to `executePipe` for parity (12.2).

### Safety gate

A source-scan test asserts zero occurrences of `eval(` or `new Function(` across `packages/engine`, `packages/mcp-server`, and `apps/web` source (20.1). TypeScript `strict: true` with no exported `any` is enforced by `npm run typecheck`. The root `npm run verify` runs `build`, `typecheck`, and `test` and must exit 0 (20.5).

### Studio tests

UI is verified by example and snapshot tests, not PBT: component render snapshots, a cycle-guard interaction test, a param-form generation test, an import-error test, and a parity-badge flow test. The 50ms re-execution budget (16.5) is measured by a performance smoke test on a 20-node / 1,000-record preset, reported but not asserted as a hard gate in CI.

## Web Component Architecture (`apps/web`)

### Component tree

```
<App>
├─ <TopInstrumentStrip>        // 52px: wordmark, preset pills, param quick-bar,
│                              //       Import JSON, Run Parity, Export MCP
├─ <LeftModuleTray>            // 220px collapsible: draggable node palette
│    └─ <NodePaletteGroup>     //   Inputs / Operators / Output
├─ <CanvasPatchbay>            // flex: 1
│    ├─ <SvgConduitLayer>      //   cubic Bezier copper wires + packet pulses + count pills
│    ├─ <NodeLayer>            //   HTML node modules with input/output jacks
│    ├─ <SelectionOverlay>     //   marquee, selected node/edge highlight
│    └─ <CanvasControls>       //   pan/zoom, Fit View (bottom-left)
└─ <RightDock>                 // 380px resizable/toggleable
     ├─ <XRayTab>              //   IN/OUT/DROPPED strip, inline config editor, Table/JSON
     ├─ <ParamsRunTab>         //   auto form + JSON arguments preview
     └─ <ExportMcpTab>         //   server source, schema, snippet, POWER.md, downloads, parity badge
```

### State store

A single framework-agnostic store (plain reducer + subscription, no heavy dependency) holds:

```typescript
type StudioState = {
  graph: PipeGraph;
  runtimeParams: RuntimeParams;
  lastResult: ExecutionResult;          // recomputed on every graph/param change
  selection: { type: "node" | "edge"; id: string } | null;
  validationErrors: ValidationError[];
  view: { pan: { x: number; y: number }; zoom: number };
  presetId: string;
  liveFetch: { enabled: boolean; status: "idle" | "loading" | "error" };
  export: { artifact: CompiledMcpArtifact | null; parity: ParityReport | null };
  reducedMotion: boolean;
};
```

All mutations flow through actions (`addNode`, `moveNode`, `connect`, `deleteSelection`, `editConfig`, `setParam`, `loadPreset`, `importJson`, `importPipe`, `toggleLiveFetch`, `runParity`, `export`). Every action that changes the graph or params ends by calling `executePipe` through the engine, storing the fresh `ExecutionResult`. There is no separate execution path (14.5, 16.6): the X-Ray Inspector only reads from `lastResult`.

### Canvas / patchbay

The canvas renders an SVG conduit layer beneath an HTML node layer. Wires are cubic Bezier curves from an output brass jack to an input jack; the midpoint carries a live record-count pill from the relevant `EdgeTrace`. Animated packet pulses are scaled by record count and disabled when `prefers-reduced-motion: reduce` is detected (15.8). Dragging a node updates `position` and redraws connected wires (15.2). Dragging from an output jack to an input jack proposes an edge; the store runs `validateGraph` on the candidate graph first, and if a `CycleError` results, the edge is rejected and the message is shown (15.3, 15.4). `Delete`/`Backspace` removes the selection and all attached edges, then re-executes (15.5).

### X-Ray Inspector

Selecting a node shows its `NodeTrace` `inCount`/`outCount`/`droppedCount`/`durationMs`; selecting an edge shows its `EdgeTrace` `recordCount`/`records` (16.1, 16.2). Table and JSON views toggle over the selected records (16.3). An inline config editor writes back to the node config and triggers re-execution, refreshing the panel from the new result (16.4).

### Param playground

Generates one input per `ParamNode`: text for `string`, number for `number`, toggle for `boolean`, select for any param with an `enum` (17.1). Changing an input updates `runtimeParams` and re-executes (17.2). The tab displays the current params as the JSON `arguments` object an MCP `tools/call` would send (17.3) and shows `PARAM_TYPE_MISMATCH`/`PARAM_ENUM_MISMATCH` beside the offending input (17.4).

### Data import and HN Algolia fetch

Importing a JSON file sets the selected source node's records: an array of objects is used directly (18.1); an object with exactly one array-of-objects property uses that array (18.2); anything else shows a file-named error and leaves records unchanged (18.3). The live HN Algolia toggle fetches the search API from the browser and stores the `hits` array as source records (18.4), with a 10-second timeout and failure fallback (18.5). Importing a `.hexpipe.json` loads through `deserializePipe` and surfaces serializer or validator errors (18.6).

### Export panel and parity flow

`Export MCP` opens the panel with the standalone server source, derived `inputSchema`, Kiro MCP snippet, and `POWER.md`, each with a copy control (19.1). Download buttons emit the `.mjs` (19.2), the `.hexpipe.json` (19.3), and a browser-generated zip of all five artifacts (19.4). `Run Parity` evaluates the compiled runner by importing it as a module via a `blob:`/data-URL module script or Web Worker — never `eval` or `new Function` (19.8) — with the current params, compares to the executor output, and shows a patina `Parity verified` badge or a cinnabar `Parity failed` badge with the first differing JSON path (19.5, 19.6, 19.7).

### Presets

Four presets ship as inline `PipeGraph`s with sample data and at least one param node each: GitHub Issue Triage, CVE Advisory Digest, HN Signal Alchemist, Incident Log Autopsy (14.3). On load the Studio opens GitHub Issue Triage, executes it, and renders the canvas with record counts on every edge (14.2). Selecting a preset pill replaces the graph and re-executes (14.4). The same preset `.hexpipe.json` files are shipped in `packages/mcp-server/pipes` for the workspace server (13.10).
