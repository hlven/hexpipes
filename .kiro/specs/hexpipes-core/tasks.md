# Implementation Plan: hexpipes-core

## Overview

The plan builds HEXPIPES bottom-up in TypeScript (strict). It starts with the pure `@hexpipes/engine` core (types, validation, topology, evaluator, operators, runner, executor), then adds schema derivation, serialization, the embeddable `RUNNER_SOURCE`, and the zero-dependency standalone MCP codegen. Next comes the `@hexpipes/mcp-server` workspace server with the four preset pipes and the `power/` bundle, followed by the React "Obsidian Drafting Table" Studio in `apps/web`. It ends with an end-to-end parity suite that spawns each exported `<pipe-id>-mcp.mjs` with plain `node` and compares its output with `executePipe`. Property tests P1–P11 from design.md live in `packages/engine/tests/pbt.test.ts` and each one is a separate sub-task placed next to the code it checks.

## Tasks

- [x] 1. Engine foundation: types and JSON/path helpers
  - [x] 1.1 Define the PipeGraph v1 type model and public entry point
    - Create `packages/engine/src/types.ts` with `PipeGraph`, `NodeKind`, `NODE_KINDS` (the 9 kinds as a readonly tuple), `PipeEdge`, `CanvasPosition`, `Record`, `Json`, `RecordStream`, the `PipeNode` discriminated union and all 9 node variants, `TransformOp`, `MathExpr`/`MathOperand`/`MathOp`, `Aggregation`/`AggKind`, `Predicate`/`PredicateOp`, `SAMPLE_SIZE = 5`, `ExecutionResult`, `NodeTrace`, `EdgeTrace`, `ValidationErrorCode`, `ValidationError`, `CycleError`, `SerializeError`, `DeserializeResult`, `CompiledMcpArtifact`, `CompileResult`, `JsonSchemaObject`, `JsonSchemaProperty`, `RuntimeParams`, `ParityReport`
    - Give `UnionNode.config` the plain type `{ [key: string]: never }` instead of the conditional type sketched in design.md
    - Create `packages/engine/src/index.ts` re-exporting the types; no `any` in any exported signature
    - _Requirements: 1.1, 1.2, 20.4_

  - [x] 1.2 Implement field-path and JSON helpers
    - Create `packages/engine/src/paths.ts` with `getFieldPath(record, path)` (dot segments, numeric array indices, `undefined` for missing, distinct from stored `null`) and `setFieldPath(record, path, value)` returning a new record (structural clone, input never mutated)
    - Create `packages/engine/src/json.ts` with `deepEqual` (arrays ordered, object keys compared as sets), `cmp` (deterministic ordering of numbers, strings, booleans, `null`), `asString`, `stableStringify` (sorted keys), and a pure synchronous `hashJson` (FNV-1a over `stableStringify`) usable in browser and Node
    - Keep both modules free of imports with side effects so they can be bundled into `RUNNER_SOURCE`
    - _Requirements: 4.5, 8.2, 12.3_

  - [x]* 1.3 Write unit tests for path and JSON helpers
    - `packages/engine/tests/paths.test.ts`: nested objects, `labels.0.name` array indexing, missing vs `null`, `setFieldPath` creates intermediates and does not mutate input, `deepEqual` key-order independence
    - _Requirements: 4.5, 8.2_

- [x] 2. Validation, topology, and cycle detection
  - [x] 2.1 Implement deterministic Kahn topological sort
    - Create `packages/engine/src/topo.ts` with `kahnSort(graph)` using a lexicographically sorted ready set and sorted adjacency, as in design.md
    - _Requirements: 4.1, 4.2_

  - [x] 2.2 Implement canonical cycle detection with closed path extraction
    - Add `detectCycle(graph): string[] | null` to `topo.ts`: self-loops first (`[x, x]`), then Tarjan SCC to restrict the search, iterative three-color DFS over sorted node ids and sorted neighbors, normalize each found cycle by rotating to its smallest id, and pick the lexicographically smallest normalized cycle
    - Add `formatCycleMessage(path)` producing `Cycle detected: a -> b -> a`
    - _Requirements: 3.2, 3.3, 3.4, 3.5_

  - [x] 2.3 Implement the guarded regex compiler
    - Create `packages/engine/src/predicate.ts` with `compileRegexGuarded(pattern)` returning `{ ok: true, regex } | { ok: false, message }`: reject patterns longer than 256 characters, wrap `new RegExp` in try/catch, never throw
    - Add a `RegexCache` that returns pre-validated `RegExp` instances keyed by pattern
    - _Requirements: 8.3, 8.4, 20.2_

  - [x] 2.4 Implement parameter reference scanning and interpolation
    - Create `packages/engine/src/interpolate.ts` with `collectParamRefs(config)` (every `{{name}}` token in nested string values) and `resolveParamRefs(config, values)`: a whole-string single token keeps the typed value; an embedded token substitutes the string form; substitution is literal and never evaluated
    - _Requirements: 7.1, 7.2, 7.4, 7.5_

  - [x] 2.5 Implement `validateGraph`
    - Create `packages/engine/src/validate.ts` running rules in the design's stable order: `UNKNOWN_NODE_KIND` → `DUPLICATE_NODE_ID` → `DUPLICATE_EDGE_ID` → `DANGLING_EDGE` → `OUTPUT_COUNT` → `INVALID_INPUT_PORT` → `INPUT_ARITY` → `INVALID_CONFIG` (per-kind structural schema, including `source.records` being an array of objects; message names the failing field) → `DUPLICATE_PARAM_NAME` → `UNKNOWN_PARAM` (with `nodeId`) → `INVALID_REGEX` (engine message, `nodeId`) → `CYCLE_DETECTED` (using `detectCycle`, sets `cyclePath` and formatted message)
    - Return an empty list for structurally valid graphs; never throw
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 3.1, 3.3, 3.4, 6.2, 6.7, 7.4, 8.3, 8.4_

  - [x]* 2.6 Write unit tests for validator error codes
    - `packages/engine/tests/validate.test.ts`: one hand-written malformed graph per error code, the exact `Cycle detected: a -> b -> a` message, self-loop and 2-cycle examples, and a multi-cycle graph whose reported cycle is unchanged across reversed `nodes[]`/`edges[]`
    - _Requirements: 1.3–1.11, 3.2, 3.4, 3.5, 6.2, 6.7, 7.4, 8.3, 8.4_

  - [x]* 2.7 Create shared fast-check arbitraries
    - `packages/engine/tests/arbitraries.ts` with `genDag`, `genValidGraph` (source/param roots, an acyclic operator chain, exactly one output), `genParams` (valid values keyed off a graph's param nodes, respecting enums), `genRecords`, and `genPredicate`
    - Required by every property sub-task below
    - _Requirements: 20.6_

  - [x]* 2.8 Write property test for cycle detection soundness
    - **Property 2: Cycle detection soundness**
    - **Validates: Requirements 3.7**
    - Tag `Feature: hexpipes-core, Property 2`; `numRuns >= 100`; log seed on failure

  - [x]* 2.9 Write property test for cycle detection completeness
    - **Property 3: Cycle detection completeness with exact closed path**
    - **Validates: Requirements 3.8, 3.1, 3.2, 3.3**
    - Inject a back-edge `u -> v` into a `genDag`; assert `cyclePath[0] === cyclePath.at(-1)` and every consecutive pair is an edge of the modified graph

- [x] 3. Safe evaluator and operators
  - [x] 3.1 Implement structured predicate evaluation
    - Add `evaluatePredicate(record, predicate, regexCache)` to `predicate.ts` covering the 12 operators exactly as in design.md, with no code evaluation
    - _Requirements: 8.2, 4.6_

  - [x] 3.2 Implement the `filter` operator
    - `packages/engine/src/operators/filter.ts`: input-order records passing predicates under `and`/`or`
    - _Requirements: 8.1_

  - [x] 3.3 Implement the `transform` operator
    - `packages/engine/src/operators/transform.ts`: `pick`, `omit`, `rename`, `template` (`{{field.path}}` literal substitution), `math` (structured tree over the 11 ops; divide-by-zero or non-numeric operand writes `null`), `lowercase`, `uppercase`, `coalesce` (first non-`undefined`/non-`null`), `parseNumber` (`null` when not finite); one output per input, ops applied in declared order, inputs untouched
    - _Requirements: 8.5, 8.6, 8.7, 4.5_

  - [x] 3.4 Implement the `dedupe` operator
    - `packages/engine/src/operators/dedupe.ts`: one record per distinct value (compared with `stableStringify`), `keep: first | last`, emitted in order of the kept records' input positions
    - _Requirements: 8.8_

  - [x] 3.5 Implement the `sort` operator
    - `packages/engine/src/operators/sort.ts`: stable sort by field and direction using `cmp`, missing values last in both directions, optional `limit` truncation
    - _Requirements: 8.10_

  - [x] 3.6 Implement the `group` operator
    - `packages/engine/src/operators/group.ts`: one record per key in first-appearance order with `count`, `sum`, `avg`, `min`, `max`, `first`, `collect`
    - _Requirements: 8.13_

  - [x] 3.7 Implement the `union` and `output` operators
    - `packages/engine/src/operators/union.ts`: concatenate incoming streams ordered by ascending incoming edge id
    - `packages/engine/src/operators/output.ts`: `records` shape returns the stream; `summary` shape returns `{ summary: { name, count, ...metadata }, records }`
    - _Requirements: 8.15, 8.17, 8.18_

  - [x]* 3.8 Write unit tests for operator edge cases
    - `packages/engine/tests/operators.test.ts`: each predicate op, math divide-by-zero → `null`, sort missing-value placement, dedupe `first` vs `last`, template tokens, coalesce fallthrough, group aggregations, summary output shape
    - _Requirements: 8.1–8.8, 8.10, 8.13, 8.15, 8.17, 8.18_

  - [x]* 3.9 Write property test for dedupe idempotence and monotonicity
    - **Property 5: Dedupe idempotence and monotonicity**
    - **Validates: Requirements 8.9, 8.19**

  - [x]* 3.10 Write property test for sort preservation, ordering, and limit
    - **Property 6: Sort preservation, ordering, and limit**
    - **Validates: Requirements 8.10, 8.11, 8.12**

  - [x]* 3.11 Write property test for group and union conservation
    - **Property 7: Group and union conservation**
    - **Validates: Requirements 8.14, 8.16**

- [x] 4. Pure runner and traced executor
  - [x] 4.1 Implement the pure runner `runPipe`
    - `packages/engine/src/runner.ts`: `runPipe(graph, params, clock?)` with an optional injected `clock: () => number` (absent → `durationMs: 0`); resolves param values (runtime value or `default`) and returns `PARAM_TYPE_MISMATCH` / `PARAM_ENUM_MISMATCH` naming the parameter; interpolates `{{name}}` refs; makes directly wired param values available under the param `name`; runs nodes in `kahnSort` order; builds one `NodeTrace` per node (`inCount`, `outCount`, `droppedCount = max(0, in - out)`, `sampleIn`/`sampleOut` of `SAMPLE_SIZE`, `records`) and one `EdgeTrace` per edge; catches operator exceptions as `NODE_RUNTIME_ERROR` with `nodeId`, keeping traces of completed nodes and `output: null`
    - Import only pure modules (`types`, `paths`, `json`, `topo`, `predicate`, `interpolate`, `operators/*`); no I/O, no timers, no globals
    - _Requirements: 4.1, 4.2, 4.5, 4.7, 4.8, 5.1, 5.2, 5.3, 5.6, 5.7, 5.8, 6.1, 6.3, 6.4, 6.5, 6.6, 7.1, 7.2, 7.3, 20.3_

  - [x] 4.2 Implement `executePipe`
    - `packages/engine/src/execute.ts`: run `validateGraph`; on errors return `{ output: null, errors, order: [], nodeTraces: {}, edgeTraces: {} }` (cycle case included); otherwise call `runPipe` with a `performance.now` clock; never throw
    - _Requirements: 3.1, 3.6, 5.5, 5.9_

  - [x] 4.3 Export the executor surface
    - Update `packages/engine/src/index.ts` to export `validateGraph`, `kahnSort`, `executePipe`, `deriveInputSchema`, `serializePipe`, `deserializePipe`
    - _Requirements: 1.11, 4.1_

  - [x]* 4.4 Write unit tests for the executor
    - `packages/engine/tests/execute.test.ts`: cycle returns empty traces and `output: null`, param type/enum mismatch, wired param availability, runtime error preserves earlier traces, edge traces match carried streams, inputs not mutated (deep-frozen input graph)
    - _Requirements: 3.6, 4.5, 4.8, 5.1–5.8, 6.4–6.6, 7.3_

  - [x]* 4.5 Write property test for permutation invariance and repeat determinism
    - **Property 1: Permutation invariance and repeat determinism**
    - **Validates: Requirements 4.3, 4.4**
    - Compare `output` and `order` only; `durationMs` is excluded (5.9)

  - [x]* 4.6 Write property test for filter conservation and monotonicity
    - **Property 4: Filter conservation and monotonicity**
    - **Validates: Requirements 5.4, 8.19**

- [x] 5. Schema derivation and serialization
  - [x] 5.1 Implement `deriveInputSchema`
    - `packages/engine/src/schema.ts`: `type: "object"`, one property per param keyed by `name` with `type`, `default`, `description`, optional `enum`, keys in lexicographic order, `additionalProperties: false`; empty `properties` for zero params
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 5.2 Implement `serializePipe` and `deserializePipe`
    - `packages/engine/src/serialize.ts`: two-space JSON with fixed key order (`version`, `id`, `name`, `description`, `nodes`, `edges`; nodes `id`, `kind`, `config`, `position`); deserialization returns `PARSE_ERROR` with the parser message or `UNSUPPORTED_VERSION` with `found`
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x]* 5.3 Write unit tests for serializer and schema
    - `packages/engine/tests/serialize-schema.test.ts`: invalid JSON, `version: 2`, zero-param schema literal, enum copying, key order
    - _Requirements: 2.3, 2.4, 9.3, 9.4, 9.5_

  - [x]* 5.4 Write property test for serialization round-trip and execution equivalence
    - **Property 8: Serialization round-trip and execution equivalence**
    - **Validates: Requirements 2.5, 2.6**

  - [x]* 5.5 Write property test for input schema soundness
    - **Property 9: Input schema soundness**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.6**

- [x] 6. Checkpoint - Engine core
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Embeddable runner and standalone MCP codegen
  - [x] 7.1 Generate `RUNNER_SOURCE` at build time
    - Create `packages/engine/scripts/bundle-runner.mjs` that transpiles `runner.ts` and its pure dependencies with the TypeScript compiler API (`transpileModule`), strips `import`/`export` statements, concatenates them in dependency order, and writes `packages/engine/src/runner.source.ts` exporting `RUNNER_SOURCE: string`
    - Change the engine `build` script to `node scripts/bundle-runner.mjs && tsc -p tsconfig.json`; also run the generator before `typecheck` and `test`
    - Add a test that regenerates the source in memory and asserts it equals the committed `runner.source.ts` (drift guard)
    - _Requirements: 10.3, 12.1_

  - [x] 7.2 Generate the zero-dependency standalone server
    - `packages/engine/src/compile.ts`: pure string template emitting `<pipe-id>-mcp.mjs` with a shebang, `import { createInterface } from "node:readline"` (plus `node:url` for the main guard; only `node:` imports), embedded `GRAPH`, `TOOL_NAME` (graph id with non-`[A-Za-z0-9_]` chars replaced by `_`), `INPUT_SCHEMA`, and `RUNNER_SOURCE` verbatim between `// ---- BEGIN HEXPIPES RUNNER ----` and `// ---- END HEXPIPES RUNNER ----` markers
    - JSON-RPC 2.0 loop over newline-delimited stdin: `initialize` (`protocolVersion`, `capabilities.tools`, `serverInfo` with pipe id and version), `notifications/initialized` (records initialized state, no reply), `ping` (`{}`), `tools/list`, `tools/call` (text content with `JSON.stringify(output)`; unknown tool or param failure → `isError: true`), unknown method `-32601`, malformed line `-32700` and keep reading; stdout carries only JSON-RPC, diagnostics go to stderr
    - Export `runPipe` and `GRAPH` from the module and start the stdio loop only when the file is the process entry point, so tests and the Studio can import the runner without attaching to stdin
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 10.13_

  - [x] 7.3 Emit Kiro config, Power bundle, and zip manifest
    - Extend `compile.ts` so `compileStandaloneMcpServer(graph)` returns `{ ok: false, errors }` for invalid graphs, otherwise a `CompiledMcpArtifact` with `pipeJson` (serializer output), `kiroMcpSnippet` (`{ "mcpServers": { "<pipe-id>": { "command": "node", "args": ["<pipe-id>-mcp.mjs"] } } }`), `powerMd` (name, description, tool name, param table, example `kiro-cli` invocation), `powerMcpJson` (same command/args), `inputSchema`, `toolName`, and `zipManifest` ordered `<pipe-id>-mcp.mjs`, `<pipe-id>.hexpipe.json`, `.kiro/settings/mcp.json`, `power/POWER.md`, `power/mcp.json`
    - No timestamps or environment-dependent values in any output
    - _Requirements: 10.14, 11.1, 11.2, 11.3, 11.4, 19.4_

  - [x] 7.4 Implement parity helpers
    - `packages/engine/src/parity.ts`: `extractRunnerModule(standaloneSource)` returns browser-safe ESM text (the embedded `GRAPH` plus the marker-delimited runner block, with `export { runPipe, GRAPH }`, no `node:` imports); `compareOutputs(expected, actual): ParityReport` returns `{ parity: true, outputHash }` or `{ parity: false, firstDifferingPath }` (JSON-pointer-style path); `parityCheck(graph, params, compiledOutput)` runs `executePipe` and compares
    - Export `compileStandaloneMcpServer`, `extractRunnerModule`, `compareOutputs`, `parityCheck`, and `RUNNER_SOURCE` from `index.ts`
    - Note: design.md lists `parityCheck(graph, params?)`; the engine cannot import generated code without dynamic module loading, so the host supplies the compiled output
    - _Requirements: 12.3, 12.4, 19.5_

  - [x]* 7.5 Write unit tests for the compiler
    - `packages/engine/tests/compile.test.ts`: file names, only `node:` imports in the `.mjs`, no `eval(`/`new Function(` in output, snippet and `power/mcp.json` shapes match, POWER.md param table rows, invalid graph returns errors, `compareOutputs` reports the first differing path
    - _Requirements: 10.1, 10.2, 10.14, 11.1, 11.2, 11.3, 12.3, 12.4_

  - [x]* 7.6 Write property test for codegen determinism
    - **Property 10: Codegen determinism**
    - **Validates: Requirements 11.4**

  - [x]* 7.7 Write property test for browser-to-MCP output parity
    - **Property 11: Browser-to-MCP output parity**
    - **Validates: Requirements 12.1, 12.2**
    - Import the compiled `.mjs` as a `data:text/javascript` module (main guard keeps stdin untouched), call its `runPipe(GRAPH, params)`, and assert Deep_Equal to `executePipe(graph, params).output`

- [x] 8. Checkpoint - Engine codegen
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Workspace MCP server (`@hexpipes/mcp-server`)
  - [x] 9.1 Author the four preset pipes
    - `packages/mcp-server/pipes/github-issue-triage.hexpipe.json`, `cve-advisory-digest.hexpipe.json`, `hn-signal-alchemist.hexpipe.json`, `incident-log-autopsy.hexpipe.json`: inline sample data (realistic, 20–200 records each), at least one param node each, canvas positions, and together covering all 9 node kinds and all 12 predicate ops
    - _Requirements: 13.10, 14.3_

  - [x] 9.2 Implement the safe pipe registry
    - `packages/mcp-server/src/pipes.ts`: resolve the pipes directory relative to the module URL; reject ids containing `/`, `\`, or `..` before any file-system call; build an id whitelist from `readdir`; load via `deserializePipe`; unknown ids return an error listing available ids
    - _Requirements: 13.8, 13.9_

  - [x] 9.3 Implement tool handlers as pure functions
    - `packages/mcp-server/src/tools.ts`: `listPipes` (id, name, description, paramNames, sorted by id), `inspectPipe` (nodes, edges, order, inputSchema), `runPipe` (output plus `nodeSummary` of `inCount`/`outCount`/`droppedCount`), `validatePipe` (by id or inline graph), `compilePipeToMcp` (artifact file contents); all execution through `@hexpipes/engine`; failures return `{ isError: true }` results
    - _Requirements: 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8_

  - [x] 9.4 Wire the SDK stdio server
    - `packages/mcp-server/src/index.ts`: shebang, `McpServer` + `StdioServerTransport` from `@modelcontextprotocol/sdk`, register the five tools with zod input schemas, log only to stderr
    - _Requirements: 13.1, 13.2_

  - [x]* 9.5 Write unit tests for tool handlers
    - `packages/mcp-server/tests/tools.test.ts`: every preset validates with zero errors, list sorting, unknown id lists ids, `../x` and `a/b` rejected without file access (spy on `fs`), `runPipe` output Deep_Equal to `executePipe` for each preset
    - _Requirements: 12.2, 13.3–13.10_

  - [x]* 9.6 Write SDK client integration test
    - `packages/mcp-server/tests/server.test.ts`: spawn `dist/index.js` with the SDK `Client` + `StdioClientTransport`, list tools, and call each of the five tools once
    - _Requirements: 13.1, 13.3–13.7_

- [x] 10. Kiro Power bundle (`power/`)
  - [x] 10.1 Write the workspace Power bundle
    - `power/POWER.md` (what HEXPIPES does, the five tools with arguments, preset list, example `kiro-cli` prompts), `power/mcp.json` registering `node packages/mcp-server/dist/index.js`, and `power/skills/pipe-compiler/SKILL.md` describing how to compile a pipe with `compile_pipe_to_mcp` and register the output
    - _Requirements: 11.2, 11.3, 13.1_

  - [x]* 10.2 Write a Power bundle consistency test
    - `packages/mcp-server/tests/power.test.ts`: `power/mcp.json` parses, its args point at the mcp-server build output path, and POWER.md names every registered tool
    - _Requirements: 11.3_

- [x] 11. Checkpoint - MCP server and Power
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Web Studio (`apps/web`, Obsidian Drafting Table)
  - [x] 12.1 Set up web test infrastructure
    - Add `vitest`, `jsdom`, and `@testing-library/react` dev dependencies, a `test` script (`vitest run`) and test environment config in `apps/web`, and add `test:web` to the root `test` script so `npm run verify` covers the Studio
    - _Requirements: 20.5_

  - [x] 12.2 Create design tokens and the layout shell
    - `apps/web/src/index.css` (Tailwind v4 theme: obsidian surfaces, copper conduits, brass jacks, patina success, cinnabar error) and `apps/web/src/components/StudioLayout.tsx` with a 52px top strip, 220px collapsible left tray, flexible canvas, and 380px resizable right dock with X-Ray, Params & Run, and Export MCP tabs
    - _Requirements: 14.6_

  - [x] 12.3 Load presets from the shared pipe files
    - `apps/web/src/presets.ts`: import the four `packages/mcp-server/pipes/*.hexpipe.json` files with Vite `?raw`, parse through `deserializePipe`, expose them in fixed order with GitHub Issue Triage first; add `?raw` module typing in `vite-env.d.ts`
    - _Requirements: 13.10, 14.3, 2.2_

  - [x] 12.4 Implement the Studio store
    - `apps/web/src/state/store.ts`: reducer + subscription holding `StudioState` from design.md, with actions `addNode` (unique id, per-kind default config), `moveNode`, `connect` (validate candidate graph; on `CYCLE_DETECTED` reject and expose the Cycle_Error message), `deleteSelection` (drops attached edges), `editConfig`, `setParam`, `loadPreset`, `importJson`, `importPipe`, `toggleLiveFetch`, `setParity`, `setArtifact`, `select`; every graph or param change re-runs `executePipe` and stores `lastResult` and `validationErrors`; plus a `useStudio` React hook
    - _Requirements: 14.4, 14.5, 15.1, 15.3, 15.4, 15.5, 16.4, 16.6, 17.2_

  - [x]* 12.5 Write store unit tests
    - `apps/web/tests/store.test.ts`: cycle-forming `connect` is rejected with the exact message and adds no edge, delete removes attached edges and re-executes, `setParam` re-executes, `loadPreset` replaces the graph
    - _Requirements: 15.3, 15.4, 15.5, 17.2, 14.4_

  - [x] 12.6 Build the top instrument strip
    - `apps/web/src/components/TopInstrumentStrip.tsx`: wordmark, preset pills dispatching `loadPreset`, param quick-bar, Import JSON, Run Parity, and Export MCP buttons
    - _Requirements: 14.4, 14.6, 19.1_

  - [x] 12.7 Build the left module tray
    - `apps/web/src/components/LeftModuleTray.tsx`: collapsible palette grouped Inputs / Operators / Output with HTML5 drag payloads for the 9 node kinds
    - _Requirements: 15.1_

  - [x] 12.8 Build the node layer
    - `apps/web/src/canvas/NodeLayer.tsx`: node modules with brass input/output jacks, in/out count readout, drag-to-move dispatching `moveNode`, jack-to-jack drag proposing `connect`, selection, cinnabar outline for nodes with validation errors
    - _Requirements: 15.2, 15.3, 15.7_

  - [x] 12.9 Build the SVG conduit layer
    - `apps/web/src/canvas/SvgConduitLayer.tsx`: cubic Bezier copper wires between jacks, a midpoint record-count pill from each `EdgeTrace`, packet pulses scaled by record count and disabled under `prefers-reduced-motion: reduce`, edge selection, cinnabar for errored edges
    - _Requirements: 14.2, 15.2, 15.7, 15.8_

  - [x] 12.10 Compose the canvas patchbay
    - `apps/web/src/canvas/CanvasPatchbay.tsx`: pan/zoom transform, `Fit View` control, drop handler for tray drags calling `addNode` at the drop position, and `Delete`/`Backspace` key handling dispatching `deleteSelection`; display the cycle rejection message
    - _Requirements: 15.1, 15.4, 15.5, 15.6_

  - [x] 12.11 Build the X-Ray Inspector tab
    - `apps/web/src/dock/XRayTab.tsx`: IN/OUT/DROPPED strip and `durationMs` for a selected node, `recordCount` and records for a selected edge, Table/JSON view toggle, inline config JSON editor dispatching `editConfig`, validation error list; reads only from `lastResult`
    - _Requirements: 15.7, 16.1, 16.2, 16.3, 16.4, 16.6_

  - [x] 12.12 Build the Params & Run tab
    - `apps/web/src/dock/ParamsRunTab.tsx`: one input per param node (text, number, toggle, or select when `enum` is set), dispatches `setParam`, shows the `tools/call` `arguments` JSON preview, and shows `PARAM_TYPE_MISMATCH`/`PARAM_ENUM_MISMATCH` beside the offending input
    - _Requirements: 17.1, 17.2, 17.3, 17.4_

  - [x] 12.13 Implement JSON import and HN Algolia live fetch
    - `apps/web/src/io/importJson.ts`: pure `extractRecords(text, fileName)` (array of objects, or an object with exactly one array-of-objects property; otherwise an error naming the file) and `.hexpipe.json` loading via `deserializePipe` + `validateGraph`
    - `apps/web/src/io/liveFetch.ts`: fetch the HN Algolia search API with an `AbortController` 10-second timeout, return `hits` as records, and on failure report the error, keep sample records, and switch the toggle off
    - Wire both into the store actions `importJson`, `importPipe`, and `toggleLiveFetch`
    - _Requirements: 6.3, 18.1, 18.2, 18.3, 18.4, 18.5, 18.6_

  - [x]* 12.14 Write unit tests for import and live fetch
    - `apps/web/tests/io.test.ts`: array input, single-array-property object, invalid JSON and no-array errors naming the file, mocked fetch timeout and failure fallback
    - _Requirements: 18.1, 18.2, 18.3, 18.5, 18.6_

  - [x] 12.15 Build the Export MCP tab
    - `apps/web/src/dock/ExportMcpTab.tsx`: call `compileStandaloneMcpServer`, show standalone source, `inputSchema`, Kiro snippet, and POWER.md each with a copy control; download buttons for `<pipe-id>-mcp.mjs`, `<pipe-id>.hexpipe.json`, and a `fflate` `zipSync` archive built from `zipManifest`
    - _Requirements: 19.1, 19.2, 19.3, 19.4_

  - [x] 12.16 Implement browser parity verification
    - `apps/web/src/parity/runCompiled.ts`: take `extractRunnerModule(artifact.files.standaloneServer.contents)`, load it as a `Blob` module URL via `import(/* @vite-ignore */ url)` (no `eval`/`new Function`), call `runPipe(GRAPH, runtimeParams)`, compare with `compareOutputs`, and revoke the URL
    - Add a `useRunParity` hook used by the Run Parity button in `TopInstrumentStrip.tsx` and in `ExportMcpTab.tsx`, showing a patina `Parity verified` badge or a cinnabar `Parity failed` badge with the first differing path
    - _Requirements: 12.3, 12.4, 19.5, 19.6, 19.7, 19.8_

  - [x] 12.17 Wire the Studio application
    - `apps/web/src/App.tsx` and `apps/web/src/main.tsx`: compose `StudioLayout` with the strip, tray, canvas, and dock tabs; on load open GitHub Issue Triage, execute it, and render record counts on every edge; no backend requests
    - _Requirements: 14.1, 14.2, 14.5, 14.6_

  - [x]* 12.18 Write Studio component tests
    - `apps/web/tests/components.test.tsx`: initial render shows the GitHub Issue Triage preset with edge counts, param form controls per type, import error display, cycle-guard message on a rejected connection, parity badge states (mocked runner), Table/JSON toggle
    - _Requirements: 14.2, 15.4, 16.3, 17.1, 18.3, 19.6, 19.7_

  - [x]* 12.19 Write the re-execution performance smoke test
    - `apps/web/tests/perf.test.ts`: time `editConfig` re-execution on a 20-node / 1,000-record graph and report the duration without failing CI on it
    - _Requirements: 16.5_

- [x] 13. Checkpoint - Studio
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. End-to-end parity verification and safety gate
  - [x] 14.1 Write the stdio JSON-RPC test harness
    - `packages/mcp-server/tests/e2e/stdioHarness.ts`: write a compiled `.mjs` into a fresh temp directory with no `package.json` or `node_modules`, spawn it with `process.execPath` (plain `node`, no install), send newline-delimited JSON-RPC, await replies by `id`, collect stdout and stderr separately, and enforce a per-request timeout
    - _Requirements: 10.2, 10.4_

  - [x] 14.2 Write the end-to-end parity test for all presets
    - `packages/mcp-server/tests/e2e-parity.test.ts`: for each of the four presets, compile → write → spawn; send `initialize` (check `protocolVersion`, `capabilities.tools`, `serverInfo`), `notifications/initialized` (assert no reply), `tools/list` (tool name, description, `inputSchema` equal to `deriveInputSchema`), `tools/call` with default params and with every enum value or a varied value per param (parse the text content and assert Deep_Equal to `executePipe(graph, params).output`), `ping` (`{}`), an unknown method (`-32601`), a malformed line (`-32700`, then a successful `ping`), an unknown tool and an invalid param (`isError: true`); assert every stdout line is valid JSON-RPC
    - _Requirements: 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 10.13, 12.1, 12.2_

  - [x] 14.3 Write the source safety scan test
    - `packages/engine/tests/safety.test.ts`: scan `packages/engine/src`, `packages/mcp-server/src`, and `apps/web/src` for `eval(` and `new Function(`; scan the runner and operator modules for `fetch`, `node:fs`, `setTimeout`, `setInterval`, and `Date.now`
    - _Requirements: 4.6, 20.1, 20.3_

- [x] 15. Final checkpoint - `npm run verify`
  - Run `npm run verify` at the repository root and confirm `build`, `typecheck`, and `test` exit 0 across engine, mcp-server, and web.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 20.4, 20.5, 20.6_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Tasks 14.1–14.3 are required because they back the parity promise and the safety gate.
- Property sub-tasks all write `packages/engine/tests/pbt.test.ts`, run at least 100 iterations, log the seed on failure, and are tagged `Feature: hexpipes-core, Property {n}`.
- Two deliberate refinements of design.md: `parityCheck` takes the compiled output as an argument (7.4), and the standalone `.mjs` exports `runPipe` behind an entry-point guard so tests and the Studio can import it without starting the stdio loop (7.2).
- Studio presets load from the same `packages/mcp-server/pipes` files the workspace server serves, so the two cannot drift.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "2.3", "2.4"] },
    { "id": 3, "tasks": ["2.2", "3.1", "3.3", "3.4", "3.5", "3.6", "3.7"] },
    { "id": 4, "tasks": ["2.5", "3.2"] },
    { "id": 5, "tasks": ["2.6", "2.7", "3.8"] },
    { "id": 6, "tasks": ["2.8", "4.1", "5.1", "5.2"] },
    { "id": 7, "tasks": ["2.9", "4.2", "5.3"] },
    { "id": 8, "tasks": ["3.9", "4.3"] },
    { "id": 9, "tasks": ["3.10", "4.4"] },
    { "id": 10, "tasks": ["3.11"] },
    { "id": 11, "tasks": ["4.5"] },
    { "id": 12, "tasks": ["4.6"] },
    { "id": 13, "tasks": ["5.4"] },
    { "id": 14, "tasks": ["5.5"] },
    { "id": 15, "tasks": ["6"] },
    { "id": 16, "tasks": ["7.1"] },
    { "id": 17, "tasks": ["7.2"] },
    { "id": 18, "tasks": ["7.3"] },
    { "id": 19, "tasks": ["7.4"] },
    { "id": 20, "tasks": ["7.5", "7.6"] },
    { "id": 21, "tasks": ["7.7"] },
    { "id": 22, "tasks": ["8"] },
    { "id": 23, "tasks": ["9.1", "9.2", "10.1"] },
    { "id": 24, "tasks": ["9.3", "10.2"] },
    { "id": 25, "tasks": ["9.4", "9.5"] },
    { "id": 26, "tasks": ["9.6"] },
    { "id": 27, "tasks": ["11"] },
    { "id": 28, "tasks": ["12.1", "12.2"] },
    { "id": 29, "tasks": ["12.3"] },
    { "id": 30, "tasks": ["12.4"] },
    { "id": 31, "tasks": ["12.5", "12.6", "12.7", "12.8", "12.9", "12.11", "12.12", "12.13"] },
    { "id": 32, "tasks": ["12.10", "12.14", "12.15"] },
    { "id": 33, "tasks": ["12.16"] },
    { "id": 34, "tasks": ["12.17"] },
    { "id": 35, "tasks": ["12.18", "12.19"] },
    { "id": 36, "tasks": ["13"] },
    { "id": 37, "tasks": ["14.1", "14.3"] },
    { "id": 38, "tasks": ["14.2"] },
    { "id": 39, "tasks": ["15"] }
  ]
}
```
