---
inclusion: fileMatch
fileMatchPattern: "packages/**"
---

# Property-Based Testing (PBT) Standards (`fast-check`)

Every engine invariant in `packages/engine` MUST be backed by both deterministic unit tests AND `fast-check` property-based tests in `packages/engine/tests/pbt.test.ts` (minimum 100 runs per property, seeded reproducibility on failure).

## Mandatory PBT Properties
1. **Cycle Detection Soundness & Completeness**:
   - Every randomly generated DAG passes `validateGraph()` with zero cycle errors.
   - Injecting ANY back-edge into a generated DAG makes `validateGraph()` return a `CYCLE_DETECTED` error whose reported `cyclePath` forms a valid closed cycle in the graph.
2. **Permutation Invariance (Determinism)**:
   - Shuffling `graph.nodes` and `graph.edges` arrays arbitrarily produces deeply identical `executePipe()` output records.
3. **Serialization Round-Trip Equivalence**:
   - `executePipe(deserializePipe(serializePipe(g)), params)` === `executePipe(g, params)` for all valid generated graphs.
4. **Operator Algebraic Laws**:
   - **Filter monotonicity**: `filter(records).length <= records.length`, and `inCount === outCount + droppedCount`.
   - **Dedupe idempotence**: `dedupe(dedupe(records, key), key)` === `dedupe(records, key)` and `dedupe(records).length <= records.length`.
   - **Sort preservation & ordering**: `sort(records)` without limit is a permutation of `records` (same multiset/length) and satisfies pairwise monotonic ordering; with `limit = k`, length is `min(records.length, k)`.
   - **Group conservation**: sum of `count` across all groups equals input record count.
   - **Union conservation**: `union(A, B).length === A.length + B.length`.
5. **Browser ↔ Exported Standalone MCP Server Parity**:
   - Compiling a generated parameterized graph via `compileStandaloneMcpServer(graph)` and evaluating the exported runner module directly in Node with random valid parameters MUST produce deeply identical JSON output to `executePipe(graph, params)`!
6. **Param-to-JSON-Schema Soundness**:
   - Every `param` node appears in the compiled MCP tool `inputSchema.properties` with exact JSON Schema type (`string | number | boolean`), default, and optional `enum`.
