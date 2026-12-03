# Requirements Document

## Introduction

HEXPIPES brings back Yahoo! Pipes (2007–2015) for AI agents. A developer wires a deterministic dataflow pipe in a browser Studio, inspects every record on every wire, and compiles the pipe in one click into a standalone MCP server plus a Kiro Power that `kiro-cli` invokes live. The browser preview and the MCP invocation return identical output.

The feature spans four workspace units:

- `packages/engine` (`@hexpipes/engine`): the only isomorphic runtime. It owns graph validation, topological sorting, operator evaluation, parameter interpolation, JSON Schema derivation, serialization, and standalone MCP code generation.
- `packages/mcp-server` (`@hexpipes/mcp-server`): a workspace MCP server built on the official `@modelcontextprotocol/sdk` that serves `.hexpipe.json` files from `packages/mcp-server/pipes`.
- `apps/web` (`@hexpipes/web`): the client-side "Obsidian Drafting Table" Studio.
- `power/`: the Kiro Power bundle.

Constraints: no `eval()` or `new Function()`, guarded regex compilation, no required backend, TypeScript `strict: true`, no `any` in exported APIs, and `npm run verify` (`build && typecheck && test`) passes.

## Glossary

- **Engine**: The `@hexpipes/engine` package in `packages/engine`, the single runtime that validates, sorts, and executes Pipe_Graphs and generates code.
- **Pipe_Graph**: A versioned (`version: 1`) JSON document with `id`, `name`, `description`, `nodes[]`, and `edges[]` describing a dataflow pipe.
- **Node**: An element of `Pipe_Graph.nodes[]` with a unique string `id`, a `kind` from the nine Node_Kinds, a `config` object, and an optional canvas `position`.
- **Node_Kind**: One of `source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, `output`.
- **Edge**: An element of `Pipe_Graph.edges[]` with a unique string `id`, a `source` Node id, and a `target` Node id, carrying a Record_Stream from source to target.
- **Record**: A JSON object value flowing through a Pipe_Graph.
- **Record_Stream**: An ordered array of Records.
- **Field_Path**: A dot-separated path (for example `user.login` or `labels.0.name`) that addresses a nested value inside a Record.
- **Predicate**: A structured filter condition `{ field, op, value }` where `op` is one of `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `not_contains`, `regex`, `in`, `exists`, `not_exists`.
- **Param_Node**: A Node of kind `param` declaring a runtime input with `name`, `type` (`string | number | boolean`), `default`, `description`, and optional `enum`.
- **Runtime_Params**: A key-value object supplying values for Param_Nodes at execution time.
- **Param_Reference**: A `{{paramName}}` token inside a Node config string value that resolves to a Runtime_Params value.
- **Validator**: The Engine function `validateGraph(graph)` that returns a list of structured Validation_Errors.
- **Validation_Error**: A structured object `{ code, message, nodeId?, edgeId?, cyclePath? }`.
- **Cycle_Error**: A Validation_Error with code `CYCLE_DETECTED` and an ordered `cyclePath` array of Node ids whose first and last entries are equal.
- **Executor**: The Engine function `executePipe(graph, runtimeParams)` that returns an Execution_Result.
- **Execution_Result**: An object containing `output`, `nodeTraces`, `edgeTraces`, `order` (the executed topological order), and `errors`.
- **Node_Trace**: Per-Node telemetry `{ nodeId, inCount, outCount, droppedCount, durationMs, sampleIn, sampleOut, records }`.
- **Edge_Trace**: Per-Edge telemetry `{ edgeId, recordCount, records }`.
- **Sample_Size**: The maximum number of Records in `sampleIn` and `sampleOut`, fixed at 5.
- **Serializer**: The Engine functions `serializePipe(graph)` (Pipe_Graph to `.hexpipe.json` text) and `deserializePipe(text)` (text to validated Pipe_Graph).
- **Schema_Deriver**: The Engine function that derives an MCP tool `inputSchema` (JSON Schema object) from the Param_Nodes of a Pipe_Graph.
- **Compiler**: The Engine function `compileStandaloneMcpServer(graph)` that produces an Export_Bundle.
- **Export_Bundle**: The compiled artifacts: Standalone_Server, Kiro_MCP_Snippet, and Power_Bundle.
- **Standalone_Server**: A single-file ESM JavaScript file named `<pipe-id>-mcp.mjs` that embeds the Pipe_Graph and a pure runner and implements MCP over stdio using only Node.js built-in modules.
- **Kiro_MCP_Snippet**: A JSON object suitable for `.kiro/settings/mcp.json` that registers the Standalone_Server under `mcpServers`.
- **Power_Bundle**: A Kiro Power consisting of `POWER.md` and `mcp.json` that describes and registers the compiled pipe tool.
- **Workspace_MCP_Server**: The `@hexpipes/mcp-server` package that serves the `.hexpipe.json` files in `packages/mcp-server/pipes` over MCP stdio.
- **Studio**: The `@hexpipes/web` single-page application in `apps/web` that runs entirely in the browser.
- **Canvas**: The Studio's central pan/zoom patchbay surface that renders Nodes and Edges.
- **XRay_Inspector**: The Studio's right-dock tab that shows telemetry and payloads for the selected Node or Edge.
- **Param_Playground**: The Studio's right-dock tab with a form generated from Param_Nodes.
- **Export_Panel**: The Studio's right-dock tab that shows and downloads the Export_Bundle.
- **Preset**: A bundled Pipe_Graph with sample data. The four Presets are GitHub Issue Triage, CVE Advisory Digest, HN Signal Alchemist, and Incident Log Autopsy.
- **Parity_Check**: A comparison of the Executor output with the output of the compiled Standalone_Server runner for the same Pipe_Graph and Runtime_Params.
- **Build_Pipeline**: The root `npm run verify` script that runs `build`, `typecheck`, and `test` across all workspace packages.
- **Deep_Equal**: Structural equality of two JSON values, with arrays compared in order and object keys compared as sets.

## Requirements

### Requirement 1: Pipe_Graph v1 Model

**User Story:** As a pipe author, I want a single versioned graph format, so that the Studio, the Workspace_MCP_Server, and exported servers all read the same pipe definition.

#### Acceptance Criteria

1. THE Engine SHALL define a Pipe_Graph type with fields `version` (literal `1`), `id`, `name`, `description`, `nodes`, and `edges`.
2. THE Engine SHALL accept exactly the nine Node_Kinds `source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, and `output`.
3. IF a Pipe_Graph contains a Node whose `kind` is outside the nine Node_Kinds, THEN THE Validator SHALL return a Validation_Error with code `UNKNOWN_NODE_KIND` and the offending `nodeId`.
4. IF two Nodes in a Pipe_Graph share the same `id`, THEN THE Validator SHALL return a Validation_Error with code `DUPLICATE_NODE_ID` and the duplicated `nodeId`.
5. IF two Edges in a Pipe_Graph share the same `id`, THEN THE Validator SHALL return a Validation_Error with code `DUPLICATE_EDGE_ID` and the duplicated `edgeId`.
6. IF an Edge references a `source` or `target` Node id that is absent from `nodes[]`, THEN THE Validator SHALL return a Validation_Error with code `DANGLING_EDGE` and the offending `edgeId`.
7. IF a Pipe_Graph contains zero Nodes of kind `output` or more than one Node of kind `output`, THEN THE Validator SHALL return a Validation_Error with code `OUTPUT_COUNT`.
8. IF an Edge targets a Node of kind `source` or `param`, THEN THE Validator SHALL return a Validation_Error with code `INVALID_INPUT_PORT` and the offending `edgeId`.
9. IF a Node of kind `filter`, `transform`, `dedupe`, `sort`, `group`, or `output` has a number of incoming record Edges other than one, THEN THE Validator SHALL return a Validation_Error with code `INPUT_ARITY` and the offending `nodeId`.
10. IF a Node config fails the structural schema for the Node's kind, THEN THE Validator SHALL return a Validation_Error with code `INVALID_CONFIG`, the offending `nodeId`, and a message naming the failing config field.
11. WHEN `validateGraph` is called on a Pipe_Graph that satisfies every structural rule, THE Validator SHALL return an empty Validation_Error list.

### Requirement 2: Serialization of `.hexpipe.json`

**User Story:** As a pipe author, I want to save and load pipes as `.hexpipe.json` files, so that I can version them and run them outside the browser.

#### Acceptance Criteria

1. WHEN `serializePipe` is called with a Pipe_Graph, THE Serializer SHALL return a UTF-8 JSON text with two-space indentation representing every field of the Pipe_Graph.
2. WHEN `deserializePipe` is called with valid `.hexpipe.json` text, THE Serializer SHALL return a Pipe_Graph object equal to the serialized source.
3. IF `deserializePipe` receives text that is not valid JSON, THEN THE Serializer SHALL return a structured error with code `PARSE_ERROR` and the parser message.
4. IF `deserializePipe` receives JSON whose `version` differs from `1`, THEN THE Serializer SHALL return a structured error with code `UNSUPPORTED_VERSION`.
5. FOR ALL valid Pipe_Graphs, `deserializePipe(serializePipe(graph))` SHALL produce a Pipe_Graph that is Deep_Equal to `graph` (round-trip property).
6. FOR ALL valid Pipe_Graphs and Runtime_Params, `executePipe(deserializePipe(serializePipe(graph)), params).output` SHALL be Deep_Equal to `executePipe(graph, params).output` (execution round-trip property).

### Requirement 3: Cycle Detection

**User Story:** As a pipe author, I want any cycle reported with the exact loop of node ids, so that I can see which connection to remove.

#### Acceptance Criteria

1. WHEN `validateGraph` is called on a Pipe_Graph that contains a cycle, THE Validator SHALL return a Cycle_Error before any Node executes.
2. THE Validator SHALL detect self-loops (an Edge whose `source` equals its `target`), two-node cycles, and cycles of any length inside a strongly connected component.
3. WHEN the Validator returns a Cycle_Error, THE Validator SHALL set `cyclePath` to the ordered Node ids along the cycle, where each consecutive pair is connected by an Edge in the Pipe_Graph and the first id equals the last id.
4. WHEN the Validator returns a Cycle_Error, THE Validator SHALL set the message to the format `Cycle detected: a -> b -> a` using the ids of `cyclePath`.
5. WHEN a Pipe_Graph contains more than one cycle, THE Validator SHALL report the same Cycle_Error for every ordering of `nodes[]` and `edges[]`, choosing the cycle by lexicographic order of Node ids.
6. IF `executePipe` is called on a Pipe_Graph that contains a cycle, THEN THE Executor SHALL return an Execution_Result with the Cycle_Error in `errors`, an `output` of `null`, and empty `nodeTraces` and `edgeTraces`.
7. FOR ALL generated acyclic Pipe_Graphs, THE Validator SHALL return zero Cycle_Errors (soundness property).
8. FOR ALL generated acyclic Pipe_Graphs with one injected back-edge, THE Validator SHALL return a Cycle_Error whose `cyclePath` forms a closed cycle in the modified Pipe_Graph (completeness property).

### Requirement 4: Deterministic Topological Execution

**User Story:** As an agent developer, I want pipe execution to be fully deterministic, so that the same pipe and parameters always return the same output.

#### Acceptance Criteria

1. WHEN `executePipe` is called on a valid Pipe_Graph, THE Executor SHALL order Nodes with Kahn's algorithm, selecting the lexicographically smallest Node `id` among ready Nodes at each step.
2. WHEN `executePipe` completes, THE Executor SHALL set `Execution_Result.order` to the Node ids in executed order.
3. FOR ALL valid Pipe_Graphs and all permutations of `nodes[]` and `edges[]`, THE Executor SHALL return an `output` and `order` Deep_Equal to the unpermuted result (permutation invariance property).
4. FOR ALL valid Pipe_Graphs and Runtime_Params, two consecutive calls to `executePipe` SHALL return Deep_Equal `output` values.
5. THE Executor SHALL evaluate every operator as a pure function that leaves its input Records unmodified.
6. THE Engine SHALL evaluate graphs without calling `eval`, `new Function`, or dynamic `import()` of user-supplied text.
7. WHEN the `output` Node executes, THE Executor SHALL set `Execution_Result.output` to the payload defined by the `output` Node config.
8. IF an operator throws during evaluation, THEN THE Executor SHALL return an Execution_Result with a Validation_Error of code `NODE_RUNTIME_ERROR`, the failing `nodeId`, the error message, an `output` of `null`, and the Node_Traces of Nodes that completed before the failure.

### Requirement 5: X-Ray Tracing

**User Story:** As a pipe author, I want telemetry for every node and wire, so that I can see where records are dropped or reshaped without re-running parts of the pipe.

#### Acceptance Criteria

1. WHEN `executePipe` completes on a valid Pipe_Graph, THE Executor SHALL return exactly one Node_Trace per Node, keyed by Node id.
2. THE Executor SHALL set Node_Trace `inCount` to the total number of Records received on all incoming Edges and `outCount` to the number of Records the Node emitted.
3. THE Executor SHALL set Node_Trace `droppedCount` to `max(0, inCount - outCount)`.
4. FOR ALL Nodes of kind `filter`, THE Executor SHALL produce a Node_Trace where `inCount` equals `outCount + droppedCount` (conservation property).
5. THE Executor SHALL set Node_Trace `durationMs` to the elapsed evaluation time of the Node measured with a monotonic clock at sub-millisecond resolution.
6. THE Executor SHALL set Node_Trace `sampleIn` and `sampleOut` to the first Sample_Size Records of the Node's input and output Record_Streams.
7. THE Executor SHALL set Node_Trace `records` to the complete output Record_Stream of the Node.
8. WHEN `executePipe` completes on a valid Pipe_Graph, THE Executor SHALL return exactly one Edge_Trace per Edge with `recordCount` and `records` equal to the Record_Stream carried by that Edge.
9. THE Executor SHALL exclude `durationMs` from the determinism and parity comparisons of Requirements 4 and 9.

### Requirement 6: Source and Param Nodes

**User Story:** As a pipe author, I want source nodes that emit datasets and param nodes that declare typed inputs, so that one pipe works on many inputs.

#### Acceptance Criteria

1. WHEN a `source` Node executes, THE Executor SHALL emit the Node's inline `records` array as its output Record_Stream in stored order.
2. IF a `source` Node's `records` value is not an array of JSON objects, THEN THE Validator SHALL return a Validation_Error with code `INVALID_CONFIG` for that Node.
3. THE Engine SHALL treat a `source` Node populated from imported JSON or pre-fetched live JSON identically to an inline dataset at execution time.
4. WHEN a `param` Node executes, THE Executor SHALL resolve the Node's value from Runtime_Params by `name`, falling back to the declared `default` when the name is absent.
5. IF a Runtime_Params value does not match the declared `type` of its Param_Node, THEN THE Executor SHALL return a Validation_Error with code `PARAM_TYPE_MISMATCH` naming the parameter.
6. IF a Param_Node declares an `enum` and the resolved value is outside the `enum`, THEN THE Executor SHALL return a Validation_Error with code `PARAM_ENUM_MISMATCH` naming the parameter.
7. IF two Param_Nodes in a Pipe_Graph declare the same `name`, THEN THE Validator SHALL return a Validation_Error with code `DUPLICATE_PARAM_NAME`.

### Requirement 7: Parameter Binding

**User Story:** As a pipe author, I want to reference parameters with `{{paramName}}` inside node configs, so that agents can tune a pipe at call time.

#### Acceptance Criteria

1. WHEN a Node config string value consists of exactly one Param_Reference, THE Executor SHALL replace the string with the resolved parameter value, preserving the parameter's `string`, `number`, or `boolean` type.
2. WHEN a Node config string value contains a Param_Reference embedded in other text, THE Executor SHALL substitute the string form of the resolved parameter value into the text.
3. WHEN a Param_Node is wired by an Edge directly into another Node, THE Executor SHALL make the resolved parameter value available to that Node under the parameter `name`.
4. IF a Param_Reference names a parameter without a matching Param_Node, THEN THE Validator SHALL return a Validation_Error with code `UNKNOWN_PARAM` naming the reference and the containing `nodeId`.
5. THE Executor SHALL perform parameter interpolation as literal token substitution, without evaluating the substituted text as code.

### Requirement 8: Operator Nodes

**User Story:** As a pipe author, I want a small set of pure, composable operators, so that I can build triage, digest, and ETL pipes without writing code.

#### Acceptance Criteria

1. WHEN a `filter` Node executes, THE Executor SHALL emit, in input order, the Records for which the Predicates hold under the configured combinator (`and` requires every Predicate, `or` requires at least one).
2. THE Executor SHALL evaluate the Predicate operators `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `not_contains`, `regex`, `in`, `exists`, and `not_exists` against the value at the Predicate's Field_Path.
3. IF a `regex` Predicate pattern is syntactically invalid, THEN THE Validator SHALL return a Validation_Error with code `INVALID_REGEX`, the `nodeId`, and the regex engine's message, without throwing.
4. IF a `regex` Predicate pattern exceeds 256 characters, THEN THE Validator SHALL return a Validation_Error with code `INVALID_REGEX` for that Node.
5. WHEN a `transform` Node executes, THE Executor SHALL apply the configured operations `pick`, `omit`, `rename`, `template`, `math`, `lowercase`, `uppercase`, `coalesce`, and `parseNumber` in declared order and emit one output Record per input Record.
6. THE Executor SHALL evaluate `template` operations by substituting `{{field.path}}` tokens with Record values and SHALL evaluate `math` operations from a structured operator list (`add`, `sub`, `mul`, `div`, `mod`, `round`, `floor`, `ceil`, `abs`, `min`, `max`).
7. IF a `math` operation divides by zero or reads a non-numeric operand, THEN THE Executor SHALL write `null` to the target field.
8. WHEN a `dedupe` Node executes, THE Executor SHALL emit one Record per distinct value at the configured Field_Path, keeping the first or last occurrence according to `keep`, in order of the kept Records' input positions.
9. FOR ALL Record_Streams, applying a `dedupe` Node twice with the same config SHALL produce output Deep_Equal to applying the `dedupe` Node once (idempotence property).
10. WHEN a `sort` Node executes, THE Executor SHALL perform a stable sort by the configured Field_Path and `direction`, placing Records with missing values last, and truncate to `limit` Records when `limit` is set.
11. FOR ALL Record_Streams without a `limit`, THE Executor SHALL produce `sort` output that is a permutation of the input and is monotonic by the sort key (sort preservation property).
12. FOR ALL Record_Streams with `limit = k`, THE Executor SHALL produce `sort` output of length `min(inputLength, k)`.
13. WHEN a `group` Node executes, THE Executor SHALL emit one Record per distinct group key containing the key and the configured aggregations `count`, `sum`, `avg`, `min`, `max`, `first`, and `collect`, ordered by first appearance of each key in the input.
14. FOR ALL Record_Streams, THE Executor SHALL produce `group` output whose `count` values sum to the input Record count (group conservation property).
15. WHEN a `union` Node executes, THE Executor SHALL concatenate the incoming Record_Streams ordered by ascending incoming Edge `id`.
16. FOR ALL Record_Streams A and B, THE Executor SHALL produce `union` output of length `A.length + B.length` (union conservation property).
17. WHEN an `output` Node executes with shape `records`, THE Executor SHALL set the pipe output to the incoming Record_Stream.
18. WHEN an `output` Node executes with shape `summary`, THE Executor SHALL set the pipe output to `{ summary, records }`, where `summary` contains the output `name`, the record count, and the configured metadata.
19. FOR ALL Record_Streams, THE Executor SHALL produce `filter` and `dedupe` output with length less than or equal to the input length (monotonicity property).

### Requirement 9: MCP inputSchema Derivation

**User Story:** As an agent developer, I want the MCP tool's input schema derived from param nodes, so that agents receive accurate argument types without manual schema writing.

#### Acceptance Criteria

1. WHEN the Schema_Deriver runs on a Pipe_Graph, THE Schema_Deriver SHALL return a JSON Schema object with `type: "object"`, a `properties` entry per Param_Node keyed by `name`, and `additionalProperties: false`.
2. THE Schema_Deriver SHALL set each property's `type` to the Param_Node `type`, `default` to the Param_Node `default`, and `description` to the Param_Node `description`.
3. WHERE a Param_Node declares an `enum`, THE Schema_Deriver SHALL copy the `enum` values to the property.
4. THE Schema_Deriver SHALL list property keys in lexicographic order of parameter `name`.
5. WHEN a Pipe_Graph has zero Param_Nodes, THE Schema_Deriver SHALL return `{ "type": "object", "properties": {}, "additionalProperties": false }`.
6. FOR ALL generated Pipe_Graphs, every Param_Node SHALL appear in the derived `inputSchema.properties` with matching `type`, `default`, and `enum` (schema soundness property).

### Requirement 10: Standalone MCP Server Code Generation

**User Story:** As an agent developer, I want one-click compilation into a single runnable file, so that `kiro-cli` can call my pipe with no npm install.

#### Acceptance Criteria

1. WHEN `compileStandaloneMcpServer` is called with a valid Pipe_Graph, THE Compiler SHALL return a Standalone_Server file named `<pipe-id>-mcp.mjs` as ESM JavaScript text.
2. THE Compiler SHALL generate a Standalone_Server that imports only Node.js built-in modules using the `node:` prefix, with `node:readline` handling stdio framing.
3. THE Compiler SHALL embed the serialized Pipe_Graph and the Engine's pure runner semantics inside the Standalone_Server file.
4. WHEN a user runs `node <pipe-id>-mcp.mjs` on Node.js 18 or later without installing packages, THE Standalone_Server SHALL start and read newline-delimited JSON-RPC 2.0 messages from stdin.
5. WHEN the Standalone_Server receives an `initialize` request, THE Standalone_Server SHALL respond with `protocolVersion`, `capabilities.tools`, and `serverInfo` containing the pipe `id` and a version string.
6. WHEN the Standalone_Server receives a `notifications/initialized` notification, THE Standalone_Server SHALL record the session as initialized and send no response.
7. WHEN the Standalone_Server receives a `tools/list` request, THE Standalone_Server SHALL respond with one tool whose `name` is derived from the pipe `id`, whose `description` is the pipe `description`, and whose `inputSchema` equals the Schema_Deriver output.
8. WHEN the Standalone_Server receives a `tools/call` request for the pipe tool, THE Standalone_Server SHALL run the embedded pipe with the request `arguments` and respond with a `content` array holding one `text` item containing the JSON-serialized pipe output.
9. WHEN the Standalone_Server receives a `ping` request, THE Standalone_Server SHALL respond with an empty result object.
10. IF the Standalone_Server receives a request with an unknown method, THEN THE Standalone_Server SHALL respond with JSON-RPC error code `-32601`.
11. IF the Standalone_Server receives a line that is not valid JSON, THEN THE Standalone_Server SHALL respond with JSON-RPC error code `-32700` and continue reading stdin.
12. IF a `tools/call` request names an unknown tool or supplies arguments that fail parameter validation, THEN THE Standalone_Server SHALL respond with a tool result where `isError` is `true` and the text content describes the failure.
13. THE Standalone_Server SHALL write only JSON-RPC messages to stdout and write diagnostics to stderr.
14. WHEN `compileStandaloneMcpServer` is called with an invalid Pipe_Graph, THE Compiler SHALL return the Validation_Errors and produce no Export_Bundle.

### Requirement 11: Kiro Configuration and Power Bundle

**User Story:** As a Kiro user, I want ready-to-paste config and a Power bundle, so that I can register the compiled pipe in Kiro in under a minute.

#### Acceptance Criteria

1. WHEN the Compiler produces an Export_Bundle, THE Compiler SHALL include a Kiro_MCP_Snippet of the form `{ "mcpServers": { "<pipe-id>": { "command": "node", "args": ["<pipe-id>-mcp.mjs"] } } }`.
2. WHEN the Compiler produces an Export_Bundle, THE Compiler SHALL include a Power_Bundle `POWER.md` containing the pipe name, description, tool name, a parameter table derived from Param_Nodes, and an example `kiro-cli` invocation.
3. WHEN the Compiler produces an Export_Bundle, THE Compiler SHALL include a Power_Bundle `mcp.json` that registers the Standalone_Server with the same command and args as the Kiro_MCP_Snippet.
4. FOR ALL valid Pipe_Graphs, compiling the same Pipe_Graph twice SHALL produce byte-identical Export_Bundle files (codegen determinism property).

### Requirement 12: Browser-to-MCP Output Parity

**User Story:** As an agent developer, I want proof that the exported server returns the same output as the Studio preview, so that I can trust what I ship.

#### Acceptance Criteria

1. FOR ALL valid generated Pipe_Graphs and valid Runtime_Params, the output of the Standalone_Server runner evaluated in Node.js SHALL be Deep_Equal to `executePipe(graph, params).output` (parity property).
2. FOR ALL valid Pipe_Graphs and valid Runtime_Params, the `run_pipe` result of the Workspace_MCP_Server SHALL be Deep_Equal to `executePipe(graph, params).output`.
3. WHEN a Parity_Check finds Deep_Equal outputs, THE Engine SHALL report `{ parity: true }` with the compared output hash.
4. IF a Parity_Check finds outputs that differ, THEN THE Engine SHALL report `{ parity: false }` with the first differing JSON path.

### Requirement 13: Workspace MCP Server

**User Story:** As a Kiro user working in the repo, I want a live MCP server over the bundled pipes, so that I can list, inspect, validate, run, and compile pipes from `kiro-cli`.

#### Acceptance Criteria

1. THE Workspace_MCP_Server SHALL implement the MCP stdio transport using the official `@modelcontextprotocol/sdk` package.
2. THE Workspace_MCP_Server SHALL execute pipes through the Engine.
3. WHEN the Workspace_MCP_Server receives a `list_pipes` call, THE Workspace_MCP_Server SHALL return the `id`, `name`, `description`, and parameter names of every `.hexpipe.json` file in `packages/mcp-server/pipes`, sorted by `id`.
4. WHEN the Workspace_MCP_Server receives an `inspect_pipe` call with a pipe `id`, THE Workspace_MCP_Server SHALL return the Pipe_Graph nodes, edges, topological order, and derived `inputSchema`.
5. WHEN the Workspace_MCP_Server receives a `run_pipe` call with a pipe `id` and Runtime_Params, THE Workspace_MCP_Server SHALL return the Execution_Result `output` and a per-Node summary of `inCount`, `outCount`, and `droppedCount`.
6. WHEN the Workspace_MCP_Server receives a `validate_pipe` call with a pipe `id` or inline Pipe_Graph JSON, THE Workspace_MCP_Server SHALL return the Validator result.
7. WHEN the Workspace_MCP_Server receives a `compile_pipe_to_mcp` call with a pipe `id`, THE Workspace_MCP_Server SHALL return the Export_Bundle file contents.
8. IF a tool call references a pipe `id` that matches no file in `packages/mcp-server/pipes`, THEN THE Workspace_MCP_Server SHALL return a tool result with `isError: true` and a message listing the available pipe ids.
9. IF a tool call supplies a pipe `id` containing path separators or `..`, THEN THE Workspace_MCP_Server SHALL reject the call with `isError: true` without reading the file system.
10. THE Workspace_MCP_Server SHALL ship `.hexpipe.json` files for the four Presets in `packages/mcp-server/pipes`.

### Requirement 14: Studio Shell and Presets

**User Story:** As a first-time visitor, I want the Studio to open with a running preset, so that I see live data flowing without an empty screen or sign-up.

#### Acceptance Criteria

1. THE Studio SHALL run entirely in the browser as static files, with zero required backend requests for editing, execution, or export.
2. WHEN the Studio loads, THE Studio SHALL open the GitHub Issue Triage Preset, execute the Preset, and render the Canvas with record counts on every Edge.
3. THE Studio SHALL bundle the four Presets GitHub Issue Triage, CVE Advisory Digest, HN Signal Alchemist, and Incident Log Autopsy, each with inline sample data and at least one Param_Node.
4. WHEN the user selects a Preset pill in the top instrument strip, THE Studio SHALL replace the current Pipe_Graph with the Preset and execute the Preset.
5. THE Studio SHALL execute Pipe_Graphs through the Engine with no separate execution code path.
6. THE Studio SHALL render the layout defined by the design system: a 52px top instrument strip, a 220px collapsible left module tray, a flexible center Canvas, and a 380px right dock with X-Ray, Params & Run, and Export MCP tabs.

### Requirement 15: Canvas Editing and Cycle Guard

**User Story:** As a pipe author, I want to drag, connect, and delete nodes on a patchbay, so that I can rewire pipes by hand.

#### Acceptance Criteria

1. WHEN the user drags a Node kind from the left module tray onto the Canvas, THE Studio SHALL add a Node of that kind with a unique `id` and default config at the drop position.
2. WHEN the user drags a Node on the Canvas, THE Studio SHALL update the Node `position` and redraw connected Edges as cubic Bezier curves.
3. WHEN the user drags from a Node output jack to another Node input jack, THE Studio SHALL add an Edge between the two Nodes and re-execute the Pipe_Graph.
4. IF a proposed connection would create a cycle, THEN THE Studio SHALL reject the Edge and display the message `Cycle detected: <cyclePath joined by " -> ">` using the Validator's Cycle_Error.
5. WHEN the user presses `Delete` or `Backspace` with a Node or Edge selected, THE Studio SHALL remove the selection (and every Edge attached to a removed Node) and re-execute the Pipe_Graph.
6. THE Studio SHALL provide pan, zoom, and `Fit View` controls on the Canvas.
7. WHILE a Pipe_Graph has Validation_Errors, THE Studio SHALL mark each offending Node or Edge in the cinnabar error color and list the errors in the XRay_Inspector.
8. WHERE the operating system reports `prefers-reduced-motion: reduce`, THE Studio SHALL disable animated packet pulses on Edges.

### Requirement 16: X-Ray Inspector

**User Story:** As a pipe author, I want to click any node or wire and see what went in and came out, so that I can debug a pipe record by record.

#### Acceptance Criteria

1. WHEN the user selects a Node, THE XRay_Inspector SHALL display the Node_Trace `inCount`, `outCount`, `droppedCount`, and `durationMs` from the latest Execution_Result.
2. WHEN the user selects an Edge, THE XRay_Inspector SHALL display the Edge_Trace `recordCount` and `records`.
3. THE XRay_Inspector SHALL offer a Table view and a JSON view of the selected Node or Edge records.
4. WHEN the user edits a Node config in the XRay_Inspector, THE Studio SHALL re-execute the Pipe_Graph and refresh the XRay_Inspector with the new Execution_Result.
5. WHEN the Studio re-executes a Preset-sized Pipe_Graph (up to 20 Nodes and 1,000 Records) after a config edit, THE Studio SHALL update the XRay_Inspector within 50ms on a mid-range laptop.
6. THE XRay_Inspector SHALL read telemetry from the Execution_Result without re-running any Node.

### Requirement 17: Param Playground

**User Story:** As an agent developer, I want a form for the pipe's parameters, so that I can try the exact arguments an agent will send.

#### Acceptance Criteria

1. THE Param_Playground SHALL render one input per Param_Node: a text field for `string`, a number field for `number`, a toggle for `boolean`, and a select for any Param_Node with an `enum`.
2. WHEN the user changes a Param_Playground input, THE Studio SHALL re-execute the Pipe_Graph with the updated Runtime_Params.
3. THE Param_Playground SHALL display the Runtime_Params as the JSON `arguments` object an MCP `tools/call` request would send.
4. IF a Param_Playground value fails type or `enum` validation, THEN THE Param_Playground SHALL show the Validation_Error beside the input.

### Requirement 18: Data Import and Live Fetch

**User Story:** As a pipe author, I want to load my own JSON or fetch live public data, so that I can build pipes on real payloads.

#### Acceptance Criteria

1. WHEN the user imports a local JSON file containing an array of objects, THE Studio SHALL set the selected `source` Node records to that array and re-execute the Pipe_Graph.
2. WHEN the user imports a local JSON file containing an object with one array-of-objects property, THE Studio SHALL use that array as the `source` Node records.
3. IF an imported file is not valid JSON or contains no array of objects, THEN THE Studio SHALL display an error naming the file and leave the existing records unchanged.
4. WHERE the user enables the live HN Algolia fetch toggle, THE Studio SHALL fetch the HN Algolia search API from the browser and store the returned `hits` array as the `source` Node records.
5. IF the live HN Algolia fetch fails or exceeds 10 seconds, THEN THE Studio SHALL display the failure, keep the bundled sample records, and turn the live fetch toggle off.
6. WHEN the user imports a `.hexpipe.json` file, THE Studio SHALL load the Pipe_Graph through the Serializer and display any Serializer or Validator errors.

### Requirement 19: Export and Parity Verification in the Studio

**User Story:** As an agent developer, I want one-click export and a visible parity check, so that I can ship the pipe to Kiro with confidence.

#### Acceptance Criteria

1. WHEN the user clicks `Export MCP`, THE Studio SHALL open the Export_Panel showing the Standalone_Server source, the derived `inputSchema`, the Kiro_MCP_Snippet, and the Power_Bundle `POWER.md`, each with a copy control.
2. WHEN the user clicks `Download Standalone MCP (.mjs)`, THE Studio SHALL download the Standalone_Server as `<pipe-id>-mcp.mjs`.
3. WHEN the user clicks `Download Pipe (.hexpipe.json)`, THE Studio SHALL download the Serializer output as `<pipe-id>.hexpipe.json`.
4. WHEN the user clicks `Download Full Bundle (.zip)`, THE Studio SHALL generate in the browser a zip archive containing `<pipe-id>-mcp.mjs`, `<pipe-id>.hexpipe.json`, `.kiro/settings/mcp.json`, `power/POWER.md`, and `power/mcp.json`.
5. WHEN the user clicks `Run Parity`, THE Studio SHALL evaluate the compiled Standalone_Server runner in the browser with the current Runtime_Params and compare its output to the Executor output.
6. WHEN the Parity_Check reports `parity: true`, THE Studio SHALL show a patina `Parity verified` badge in the Export_Panel.
7. IF the Parity_Check reports `parity: false`, THEN THE Studio SHALL show a cinnabar `Parity failed` badge with the first differing JSON path.
8. THE Studio SHALL evaluate the compiled runner in a Web Worker or module blob loaded as a module script, without calling `eval` or `new Function`.

### Requirement 20: Safety, Quality, and Build Constraints

**User Story:** As a maintainer, I want strict safety and build gates, so that every operator stays safe and the repo stays releasable.

#### Acceptance Criteria

1. THE Engine, Workspace_MCP_Server, and Studio source SHALL contain zero calls to `eval` or `new Function`, enforced by a lint rule or test that scans the source.
2. THE Engine SHALL compile user regex patterns only inside a guarded constructor that returns a Validation_Error on failure.
3. THE Engine SHALL contain no network, file system, or timer side effects in operator evaluation.
4. THE Engine, Workspace_MCP_Server, and Studio SHALL compile under TypeScript `strict: true` with no `any` in exported APIs.
5. WHEN a maintainer runs `npm run verify` at the repository root, THE Build_Pipeline SHALL run `build`, `typecheck`, and `test` across all workspace packages and exit with code 0.
6. THE Engine test suite SHALL include `fast-check` property tests for Requirements 2.5, 2.6, 3.7, 3.8, 4.3, 5.4, 8.9, 8.11, 8.12, 8.14, 8.16, 8.19, 9.6, 11.4, and 12.1, each running at least 100 iterations with a reported seed on failure.
