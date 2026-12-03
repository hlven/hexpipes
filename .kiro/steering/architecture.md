---
inclusion: always
---

# HEXPIPES — Architectural Invariants

## 1. Single Isomorphic Runtime (`@hexpipes/engine`)
All graph validation, topological sorting, operator evaluation, parameter interpolation, JSON Schema derivation, and standalone MCP code generation live exclusively in `packages/engine`.
- `apps/web` executes graphs through `@hexpipes/engine` directly in the browser.
- `packages/mcp-server` executes `.hexpipe.json` graphs through the exact same `@hexpipes/engine`.
- Every exported standalone MCP server embeds the exact deterministic runtime semantics from `@hexpipes/engine`, ensuring **bit-for-bit output parity** between browser preview and live `kiro-cli` MCP tool invocations.

## 2. Deterministic DAG Execution
- **Cycle rejection**: Graphs with any cycle (self-loop, 2-cycle, or deep SCC cycle) MUST be rejected before execution with a structured `CycleError` containing the exact ordered cycle path of node IDs.
- **Stable topological ordering**: Kahn's algorithm with deterministic lexicographical tie-breaking by `node.id`. Permuting the order of `nodes[]` or `edges[]` in a serialized graph MUST NEVER alter execution outputs.
- **Zero side effects / zero `eval`**: Operator evaluation uses pure functions and explicit structured operators only (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `not_contains`, `regex`, `in`, `exists`, `not_exists`). Regex compilation is guarded against invalid syntax with clean error reporting.
- **Per-node & per-edge trace**: `executePipe(graph, runtimeParams)` returns both the final `output` AND full `nodeTraces` (`inCount`, `outCount`, `droppedCount`, `durationMs`, `sampleIn`, `sampleOut`, `records`) and `edgeTraces` (`recordCount`, `records`) so the Studio X-Ray Inspector has full visibility with zero re-computation.

## 3. Graph Schema (`PipeGraph` v1)
Supported node kinds (9 total):
1. `source` — Emits an array of JSON records (inline dataset, imported JSON, or pre-fetched live JSON).
2. `param` — Declares a typed runtime input (`string | number | boolean`, default value, description, optional enum) referenced in downstream nodes via `{{paramName}}` or directly wired; automatically compiled into MCP `inputSchema`.
3. `filter` — Filters records with combinator (`and | or`) over structured predicates; records rejected count toward `droppedCount`.
4. `transform` — Pure field projection/renaming/computed formatting (`pick`, `omit`, `rename`, `template`, `math`, `lowercase`, `uppercase`, `coalesce`, `parseNumber`).
5. `dedupe` — Deduplicates records by nested field path (`keep: "first" | "last"`).
6. `sort` — Stable sort by nested field path (`direction: "asc" | "desc"`, optional `limit`).
7. `group` — Groups records by field path and computes aggregations (`count`, `sum`, `avg`, `min`, `max`, `first`, `collect`).
8. `union` — Merges multiple upstream streams deterministically (ordered by upstream `edge.id` / `sourceNodeId`).
9. `output` — Terminal sink naming the pipe output, attaching metadata/summary, and defining the returned payload shape (`records` or `{ summary, records }`).

## 4. Exported Standalone MCP Server Invariants (Zero-Dep & Dual-Runtime)
- **Zero static `node:` imports at top level** of emitted `<pipe-id>-mcp.mjs`: guard entry-point execution with `if (typeof process !== 'undefined' && process.versions?.node && process.argv?.[1])`, dynamically `await import('node:url')` + `await import('node:path')` comparing `pathToFileURL(resolve(process.argv[1])).href === import.meta.url`, and dynamically `await import('node:readline')` ONLY inside that main branch. This lets BOTH the browser Parity button (`import(blobUrl)`) AND plain `node <pipe-id>-mcp.mjs` run the exact same bytes with zero `npm install` and full Windows path (`#`, spaces) compatibility.
- **Strict MCP stdio framing**: read with `createInterface({ input: process.stdin, crlfDelay: Infinity })`, write exclusively via `process.stdout.write(JSON.stringify(msg) + '\n')`, zero `console.log` in stdio path, echo supported `protocolVersion` (`2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`) on `initialize`, no reply on `notifications/initialized`, `{}` on `ping`, preserve request `id` verbatim.
- **Pure numeric & regex determinism**: reset `regex.lastIndex = 0` (or disallow `g`/`y` flags) before every row; `avg` returns `null` when zero finite numeric values exist (never `NaN`/`Infinity` in record outputs).

## 5. Clean Monorepo Discipline
- Workspace packages: `packages/engine` (`@hexpipes/engine`), `packages/mcp-server` (`@hexpipes/mcp-server`), `apps/web` (`@hexpipes/web`), plus `power/` (Kiro Power bundle).
- TypeScript `strict: true` everywhere. No `any` in exported APIs.
- All code must pass `npm run verify` (`build && typecheck && test`).
