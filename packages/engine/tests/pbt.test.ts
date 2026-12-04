// Property-based tests P1-P11 for @hexpipes/engine (design.md, "Correctness Properties").
//
// Every property runs at least 100 iterations. On failure the seed, the
// replay path, and the shrunk counterexample are written to stderr and the
// test fails with fast-check's report. Replay one failure with:
//   FC_SEED=<seed> FC_PATH=<path> npm run test:pbt
// Raise the iteration count with FC_NUM_RUNS=<n> (values below 100 are ignored).
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  compareOutputs,
  compileStandaloneMcpServer,
  dedupeRecords,
  deriveInputSchema,
  deserializePipe,
  detectCycle,
  executePipe,
  extractRunnerModule,
  formatCycleMessage,
  getFieldPath,
  groupRecords,
  importYahooPipe,
  kahnSort,
  runPipe,
  serializePipe,
  sortRecords,
  stableStringify,
  cmp,
  validateGraph,
} from "../src/index.js";
import type {
  CompiledMcpArtifact,
  ExecutionResult,
  Json,
  JsonSchemaObject,
  ParamNode,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Predicate,
  Record,
  RuntimeParams,
} from "../src/index.js";
import {
  defineKey,
  genAggregation,
  genDag,
  genDigraph,
  genFieldPath,
  genFilterConfig,
  genGraphWithParams,
  genId,
  genPermutationKeys,
  genPredicate,
  genRecords,
  genSortConfig,
  genValidGraph,
  permute,
} from "./arbitraries.js";
import { deepFreeze } from "./fixtures.js";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const MIN_RUNS = 100;
const envRuns = Number(process.env.FC_NUM_RUNS);
const RUNS = Number.isInteger(envRuns) && envRuns > MIN_RUNS ? envRuns : MIN_RUNS;
const envSeed = process.env.FC_SEED === undefined ? undefined : Number(process.env.FC_SEED);
const envPath = process.env.FC_PATH;

function runParameters(numRuns: number): fc.Parameters<unknown> {
  const params: fc.Parameters<unknown> = { numRuns: Math.max(MIN_RUNS, numRuns) };
  if (envSeed !== undefined && Number.isFinite(envSeed)) params.seed = envSeed;
  if (envPath) params.path = envPath;
  return params;
}

function report(tag: string, details: fc.RunDetails<unknown>): void {
  if (!details.failed) return;
  const message =
    "[" + tag + "] FAILED seed=" + details.seed + " path=" + JSON.stringify(details.counterexamplePath) +
    "\nReplay: FC_SEED=" + details.seed + " FC_PATH=" + JSON.stringify(details.counterexamplePath ?? "") + " npm run test:pbt";
  process.stderr.write(message + "\n");
  throw new Error(message + "\n" + fc.defaultReportMessage(details));
}

function check<Ts extends [unknown, ...unknown[]]>(tag: string, property: fc.IProperty<Ts>, numRuns = RUNS): void {
  report(tag, fc.check(property, runParameters(numRuns) as fc.Parameters<Ts>) as fc.RunDetails<unknown>);
}

async function checkAsync<Ts extends [unknown, ...unknown[]]>(
  tag: string,
  property: fc.IAsyncProperty<Ts>,
  numRuns = RUNS,
): Promise<void> {
  report(tag, (await fc.check(property, runParameters(numRuns) as fc.Parameters<Ts>)) as fc.RunDetails<unknown>);
}

/** Throws with the first differing JSON pointer when `actual` is not Deep_Equal to `expected`. */
function assertDeepEqual(actual: unknown, expected: unknown, label: string): void {
  const result = compareOutputs(expected, actual);
  if (!result.parity) {
    throw new Error(
      label + " differs at \"" + result.firstDifferingPath + "\"\n expected: " + stableStringify(expected) +
        "\n   actual: " + stableStringify(actual),
    );
  }
}

/** Execution result with `durationMs` zeroed (excluded from comparisons, Requirement 5.9). */
function comparable(result: ExecutionResult): { [key: string]: unknown } {
  const nodeTraces: { [key: string]: unknown } = {};
  for (const id of Object.keys(result.nodeTraces)) {
    defineKey(nodeTraces, id, { ...(result.nodeTraces[id] as object), durationMs: 0 });
  }
  return { output: result.output, order: result.order, errors: result.errors, nodeTraces, edgeTraces: result.edgeTraces };
}

/** Own-property lookup: node ids such as "constructor" must not resolve to Object.prototype members. */
function own<T>(map: { [key: string]: T }, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function assertValid(graph: PipeGraph): void {
  const errors = validateGraph(graph);
  if (errors.length > 0) throw new Error("generator produced an invalid graph: " + JSON.stringify(errors));
}

function graphOf(nodes: PipeNode[], edges: PipeEdge[]): PipeGraph {
  return { version: 1, id: "pbt", name: "pbt", description: "", nodes, edges };
}

function edgeSet(graph: PipeGraph): Set<string> {
  return new Set(graph.edges.map((e) => JSON.stringify([e.source, e.target])));
}

/** Nodes reachable from `start` (inclusive). */
function reachable(graph: PipeGraph, start: string): string[] {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const e of graph.edges) {
      if (e.source === node && !seen.has(e.target)) {
        seen.add(e.target);
        queue.push(e.target);
      }
    }
  }
  return [...seen];
}

function compareLists(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] as string;
    const y = b[i] as string;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * Brute-force oracle for the canonical cycle: self-loops first (smallest id),
 * otherwise the lexicographically smallest elementary cycle rotated to start
 * at its smallest id. Exponential; only for graphs of <= 7 nodes.
 */
function oracleCycle(graph: PipeGraph): string[] | null {
  const ids = graph.nodes.map((n) => n.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const adj = new Map<string, Set<string>>();
  for (const id of ids) adj.set(id, new Set());
  for (const e of graph.edges) adj.get(e.source)?.add(e.target);
  const loops = ids.filter((id) => adj.get(id)?.has(id));
  if (loops.length > 0) return [loops[0] as string, loops[0] as string];
  let best: string[] | null = null;
  for (const start of ids) {
    const walk = (node: string, path: string[], onPath: Set<string>): void => {
      for (const next of adj.get(node) ?? []) {
        if (next === start && path.length > 1) {
          const cycle = [...path, start];
          if (best === null || compareLists(cycle, best) < 0) best = cycle;
        } else if (next > start && !onPath.has(next)) {
          onPath.add(next);
          walk(next, [...path, next], onPath);
          onPath.delete(next);
        }
      }
    };
    walk(start, [start], new Set([start]));
  }
  return best;
}

function assertClosedCycle(graph: PipeGraph, path: string[] | undefined): void {
  if (!path) throw new Error("missing cyclePath");
  expect(path.length).toBeGreaterThanOrEqual(2);
  expect(path[0]).toBe(path[path.length - 1]);
  const edges = edgeSet(graph);
  for (let i = 0; i + 1 < path.length; i++) {
    if (!edges.has(JSON.stringify([path[i], path[i + 1]]))) {
      throw new Error("cyclePath step " + path[i] + " -> " + path[i + 1] + " is not an edge");
    }
  }
  // Elementary: no interior repeats; normalized: starts at its smallest id.
  const interior = path.slice(0, -1);
  expect(new Set(interior).size).toBe(interior.length);
  for (const id of interior) expect(path[0] as string <= id).toBe(true);
}

function shuffled(graph: PipeGraph, nodeKeys: number[], edgeKeys: number[]): PipeGraph {
  return { ...graph, nodes: permute(graph.nodes, nodeKeys), edges: permute(graph.edges, edgeKeys) };
}

/** Key identity used by dedupe: missing is distinct from stored null. */
function dedupeIdentity(record: Record, field: string): string {
  const value = getFieldPath(record, field);
  return value === undefined ? "<missing>" : stableStringify(value);
}

function isSubsequence<T>(sub: readonly T[], full: readonly T[]): boolean {
  let i = 0;
  for (const item of full) if (i < sub.length && sub[i] === item) i++;
  return i === sub.length;
}

/** True when every number anywhere in `value` is finite. */
function allFinite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(allFinite);
  if (value !== null && typeof value === "object") return Object.values(value).every(allFinite);
  return true;
}

function compile(graph: PipeGraph): CompiledMcpArtifact {
  const result = compileStandaloneMcpServer(graph);
  if (!result.ok) throw new Error("compile failed: " + JSON.stringify(result.errors));
  return result.artifact;
}

type ServerModule = {
  runPipe: (graph: PipeGraph, params?: unknown) => ExecutionResult;
  GRAPH: PipeGraph;
  INPUT_SCHEMA: JsonSchemaObject;
  TOOL_NAME: string;
  handleMcpMessage: (message: unknown) => { result?: { content?: { text: string }[]; isError?: boolean } } | null;
};

async function importSource<T>(source: string): Promise<T> {
  return (await import(/* @vite-ignore */ "data:text/javascript;base64," + Buffer.from(source, "utf8").toString("base64"))) as T;
}

function filterGraph(records: Record[], config: { combinator: "and" | "or"; predicates: Predicate[] }): PipeGraph {
  return graphOf(
    [
      { id: "src", kind: "source", config: { records } },
      { id: "flt", kind: "filter", config },
      { id: "out", kind: "output", config: { name: "o", shape: "records" } },
    ],
    [
      { id: "e1", source: "src", target: "flt" },
      { id: "e2", source: "flt", target: "out" },
    ],
  );
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

// Generous per-test timeout so FC_NUM_RUNS can be raised for deeper hunts.
vi.setConfig({ testTimeout: 600_000 });

describe("fast-check properties (Feature: hexpipes-core)", () => {
  it("generators: every genValidGraph graph passes validateGraph with zero errors", () => {
    check("generators", fc.property(genValidGraph(), (graph) => assertValid(graph)), 300);
  });

  // Feature: hexpipes-core, Property 1: Permutation invariance and repeat determinism
  it("Property 1: permuting nodes[]/edges[] never changes output, order, errors, or traces; repeat runs agree; inputs are not mutated", () => {
    check(
      "Feature: hexpipes-core, Property 1",
      fc.property(genGraphWithParams(), genPermutationKeys, genPermutationKeys, ({ graph, params }, nodeKeys, edgeKeys) => {
        assertValid(graph);
        const before = serializePipe(graph);
        const base = executePipe(graph, params);
        const again = executePipe(graph, params);
        assertDeepEqual(comparable(again), comparable(base), "repeat execution");

        const permuted = shuffled(graph, nodeKeys, edgeKeys);
        assertValid(permuted);
        const perm = executePipe(permuted, params);
        assertDeepEqual(perm.output, base.output, "permuted output");
        assertDeepEqual(perm.order, base.order, "permuted order");
        assertDeepEqual(comparable(perm), comparable(base), "permuted result");

        // Purity: a deep-frozen copy gives the same result, and the input graph is untouched.
        const frozen = deepFreeze(JSON.parse(before) as PipeGraph);
        assertDeepEqual(comparable(executePipe(frozen, params)), comparable(base), "frozen-graph execution");
        expect(serializePipe(graph)).toBe(before);

        // Traces: one per node/edge on success, with the documented arithmetic.
        if (base.errors.length === 0) {
          expect(base.order.length).toBe(graph.nodes.length);
          expect(Object.keys(base.nodeTraces).sort()).toEqual(graph.nodes.map((n) => n.id).sort());
          expect(Object.keys(base.edgeTraces).sort()).toEqual(graph.edges.map((e) => e.id).sort());
          for (const node of graph.nodes) {
            const t = own(base.nodeTraces, node.id);
            if (!t) throw new Error("missing trace for " + node.id);
            expect(t.droppedCount).toBe(Math.max(0, t.inCount - t.outCount));
            expect(t.outCount).toBe(t.records.length);
            assertDeepEqual(t.sampleOut, t.records.slice(0, 5), "sampleOut of " + node.id);
          }
          for (const edge of graph.edges) {
            const t = own(base.edgeTraces, edge.id);
            if (!t) throw new Error("missing edge trace for " + edge.id);
            const from = graph.nodes.find((n) => n.id === edge.source) as PipeNode;
            const expected = from.kind === "param" ? [] : (own(base.nodeTraces, edge.source)?.records ?? []);
            expect(t.recordCount).toBe(t.records.length);
            assertDeepEqual(t.records, expected, "edge trace " + edge.id);
          }
          expect(allFinite(base.output)).toBe(true);
        } else {
          expect(base.output).toBeNull();
          expect(base.errors.map((e) => e.code)).not.toContain("CYCLE_DETECTED");
        }
      }),
    );
  });

  // Feature: hexpipes-core, Property 2: Cycle detection soundness
  it("Property 2: generated DAGs report no cycle; kahnSort is a complete, edge-respecting, permutation-invariant order", () => {
    check(
      "Feature: hexpipes-core, Property 2",
      fc.property(genDag, genPermutationKeys, genPermutationKeys, ({ graph }, nodeKeys, edgeKeys) => {
        expect(validateGraph(graph).filter((e) => e.code === "CYCLE_DETECTED")).toEqual([]);
        expect(detectCycle(graph)).toBeNull();
        const order = kahnSort(graph);
        expect(order.length).toBe(graph.nodes.length);
        const position = new Map(order.map((id, i) => [id, i]));
        for (const e of graph.edges) expect(position.get(e.source) as number).toBeLessThan(position.get(e.target) as number);
        expect(kahnSort(shuffled(graph, nodeKeys, edgeKeys))).toEqual(order);
      }),
      200,
    );
    check(
      "Feature: hexpipes-core, Property 2 (valid pipes)",
      fc.property(genValidGraph(), (graph) => {
        expect(validateGraph(graph)).toEqual([]);
        expect(detectCycle(graph)).toBeNull();
      }),
    );
  });

  // Feature: hexpipes-core, Property 3: Cycle detection completeness with exact closed path
  it("Property 3: injecting a back-edge u -> v (v reaches u) yields CYCLE_DETECTED with a closed, real, canonical path", () => {
    check(
      "Feature: hexpipes-core, Property 3",
      fc.property(genDag, fc.nat(), fc.nat(), genPermutationKeys, genPermutationKeys, (dag, vPick, uPick, nodeKeys, edgeKeys) => {
        const v = dag.topo[vPick % dag.topo.length] as string;
        const candidates = reachable(dag.graph, v); // includes v itself: self-loop
        const u = candidates[uPick % candidates.length] as string;
        const graph: PipeGraph = { ...dag.graph, edges: [...dag.graph.edges, { id: dag.spareEdgeId, source: u, target: v }] };

        const cycles = validateGraph(graph).filter((e) => e.code === "CYCLE_DETECTED");
        expect(cycles.length).toBe(1);
        const error = cycles[0] as { cyclePath?: string[]; message: string };
        assertClosedCycle(graph, error.cyclePath);
        expect(error.message).toBe(formatCycleMessage(error.cyclePath as string[]));
        // The injected edge is on every cycle of the modified graph.
        const path = error.cyclePath as string[];
        const steps = path.slice(0, -1).map((id, i) => JSON.stringify([id, path[i + 1]]));
        expect(steps).toContain(JSON.stringify([u, v]));
        // Canonical choice, independent of array order (Requirement 3.5).
        expect(path).toEqual(oracleCycle(graph));
        const permuted = shuffled(graph, nodeKeys, edgeKeys);
        expect(validateGraph(permuted).find((e) => e.code === "CYCLE_DETECTED")?.cyclePath).toEqual(path);

        // The executor refuses to run it (Requirement 3.6).
        const result = executePipe(graph);
        expect(result.output).toBeNull();
        expect(result.nodeTraces).toEqual({});
        expect(result.edgeTraces).toEqual({});
      }),
      200,
    );
    check(
      "Feature: hexpipes-core, Property 3 (arbitrary digraphs vs brute-force oracle)",
      fc.property(genDigraph, genPermutationKeys, genPermutationKeys, (graph, nodeKeys, edgeKeys) => {
        const expected = oracleCycle(graph);
        const actual = detectCycle(graph);
        expect(actual).toEqual(expected);
        expect(detectCycle(shuffled(graph, nodeKeys, edgeKeys))).toEqual(expected);
        expect(kahnSort(graph).length === graph.nodes.length).toBe(expected === null);
        if (actual) assertClosedCycle(graph, actual);
      }),
      300,
    );
  });

  // Feature: hexpipes-core, Property 4: Filter conservation and monotonicity
  it("Property 4: filter traces conserve records, outputs are ordered subsequences, and complementary ops partition the input", () => {
    check(
      "Feature: hexpipes-core, Property 4",
      fc.property(genRecords(15), genFilterConfig(), (records, config) => {
        const result = executePipe(filterGraph(records, config));
        expect(result.errors).toEqual([]);
        const t = result.nodeTraces.flt;
        if (!t) throw new Error("missing filter trace");
        expect(t.inCount).toBe(records.length);
        expect(t.inCount).toBe(t.outCount + t.droppedCount);
        expect(t.outCount).toBeLessThanOrEqual(t.inCount);
        expect(isSubsequence(t.records, records)).toBe(true);
        expect(result.output).toEqual(t.records);
        // and(p, q) ⊆ or(p, q)
        const other = executePipe(filterGraph(records, { ...config, combinator: config.combinator === "and" ? "or" : "and" }));
        const and = config.combinator === "and" ? t.records : (other.nodeTraces.flt?.records ?? []);
        const or = config.combinator === "or" ? t.records : (other.nodeTraces.flt?.records ?? []);
        if (config.predicates.length > 0) expect(isSubsequence(and, or)).toBe(true);
      }),
      200,
    );
    const complements: [string, string][] = [
      ["eq", "neq"],
      ["contains", "not_contains"],
      ["exists", "not_exists"],
    ];
    check(
      "Feature: hexpipes-core, Property 4 (complement partition)",
      fc.property(genRecords(15), genPredicate(), fc.constantFrom(...complements), (records, predicate, [yes, no]) => {
        const positive = { ...predicate, op: yes, value: predicate.value ?? "a" } as Predicate;
        const negative = { ...positive, op: no } as Predicate;
        const kept = executePipe(filterGraph(records, { combinator: "and", predicates: [positive] }));
        const dropped = executePipe(filterGraph(records, { combinator: "and", predicates: [negative] }));
        expect(kept.errors).toEqual([]);
        expect(dropped.errors).toEqual([]);
        const a = kept.output as Record[];
        const b = dropped.output as Record[];
        expect(a.length + b.length).toBe(records.length);
        for (const r of a) expect(b.includes(r)).toBe(false);
      }),
      200,
    );
    check(
      "Feature: hexpipes-core, Property 4 (every filter node in random pipes)",
      fc.property(genGraphWithParams(), ({ graph, params }) => {
        const result = executePipe(graph, params);
        for (const node of graph.nodes) {
          const t = own(result.nodeTraces, node.id);
          if (node.kind !== "filter" || !t) continue;
          expect(t.inCount).toBe(t.outCount + t.droppedCount);
          expect(t.outCount).toBeLessThanOrEqual(t.inCount);
        }
      }),
    );
  });

  // Feature: hexpipes-core, Property 5: Dedupe idempotence and monotonicity
  it("Property 5: dedupe is idempotent, shrinking, order-preserving, and keeps exactly one record per distinct key", () => {
    check(
      "Feature: hexpipes-core, Property 5",
      fc.property(genRecords(15), genFieldPath, fc.constantFrom<"first" | "last">("first", "last"), (records, field, keep) => {
        const config = { field, keep };
        const once = dedupeRecords(records, config);
        const twice = dedupeRecords(once, config);
        assertDeepEqual(twice, once, "dedupe twice");
        expect(once.length).toBeLessThanOrEqual(records.length);
        expect(isSubsequence(once, records)).toBe(true);
        const keys = once.map((r) => dedupeIdentity(r, field));
        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(keys)).toEqual(new Set(records.map((r) => dedupeIdentity(r, field))));
        for (const r of once) {
          const id = dedupeIdentity(r, field);
          const same = records.filter((x) => dedupeIdentity(x, field) === id);
          expect(r).toBe(keep === "first" ? same[0] : same[same.length - 1]);
        }
        // Same law through the executor: src -> dedupe -> dedupe -> output.
        const g = graphOf(
          [
            { id: "src", kind: "source", config: { records } },
            { id: "d1", kind: "dedupe", config },
            { id: "d2", kind: "dedupe", config },
            { id: "out", kind: "output", config: { name: "o", shape: "records" } },
          ],
          [
            { id: "e1", source: "src", target: "d1" },
            { id: "e2", source: "d1", target: "d2" },
            { id: "e3", source: "d2", target: "out" },
          ],
        );
        const result = executePipe(g);
        expect(result.errors).toEqual([]);
        assertDeepEqual(result.output, once, "executor dedupe");
        expect(result.nodeTraces.d2?.droppedCount).toBe(0);
      }),
      200,
    );
  });

  // Feature: hexpipes-core, Property 6: Sort preservation, ordering, and limit
  it("Property 6: sort is a stable, monotonic permutation with missing/null last; limit k truncates to min(n, k)", () => {
    check(
      "Feature: hexpipes-core, Property 6",
      fc.property(genRecords(15), genSortConfig([], false), fc.integer({ min: 0, max: 20 }), (records, config, k) => {
        const sorted = sortRecords(records, config);
        expect(sorted.length).toBe(records.length);
        // Same multiset of records (by identity: the operator never copies records).
        const indexOf = sorted.map((r) => records.indexOf(r));
        expect([...indexOf].sort((a, b) => a - b)).toEqual(records.map((_, i) => i));
        expect(new Set(indexOf).size).toBe(records.length);
        const sign = config.direction === "desc" ? -1 : 1;
        const keys = sorted.map((r) => getFieldPath(r, config.field));
        const missing = keys.map((key) => key === undefined || key === null);
        for (let i = 0; i < sorted.length; i++) {
          for (let j = i + 1; j < sorted.length; j++) {
            if (missing[i] && !missing[j]) throw new Error("missing key before present key at " + i + " < " + j);
            if (missing[i] || missing[j]) {
              if (missing[i] && missing[j]) expect(indexOf[i] as number).toBeLessThan(indexOf[j] as number);
              continue;
            }
            const order = sign * cmp(keys[i] as Json, keys[j] as Json);
            expect(order).toBeLessThanOrEqual(0);
            if (order === 0) expect(indexOf[i] as number).toBeLessThan(indexOf[j] as number); // stability
          }
        }
        const limited = sortRecords(records, { ...config, limit: k });
        expect(limited.length).toBe(Math.min(records.length, k));
        expect(limited).toEqual(sorted.slice(0, k));
        // Sorting is idempotent.
        expect(sortRecords(sorted, config)).toEqual(sorted);
      }),
      200,
    );
  });

  // Feature: hexpipes-core, Property 7: Group and union conservation
  it("Property 7: group counts sum to the input size with first-appearance keys; union length is the sum of its inputs", () => {
    check(
      "Feature: hexpipes-core, Property 7 (group)",
      fc.property(genRecords(15), genFieldPath, fc.array(genAggregation, { maxLength: 3 }), (records, by, aggs) => {
        const aggregations = [{ as: "__pbt_count", kind: "count" as const }, ...aggs.filter((a) => a.as !== by)];
        const groups = groupRecords(records, { by, aggregations });
        const counts = groups.map((g) => g.__pbt_count as number);
        expect(counts.reduce((a, b) => a + b, 0)).toBe(records.length);
        for (const c of counts) expect(c).toBeGreaterThan(0);
        const keyOf = (r: Record): string => {
          const v = getFieldPath(r, by);
          return stableStringify(v === undefined ? null : v);
        };
        const firstSeen: string[] = [];
        for (const r of records) if (!firstSeen.includes(keyOf(r))) firstSeen.push(keyOf(r));
        expect(groups.length).toBe(firstSeen.length);
        expect(allFinite(groups)).toBe(true);
      }),
      200,
    );
    check(
      "Feature: hexpipes-core, Property 7 (union)",
      fc.property(
        fc.array(genRecords(8), { minLength: 1, maxLength: 4 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 5 }),
        fc.uniqueArray(genId, { minLength: 6, maxLength: 6 }),
        genPermutationKeys,
        (streams, picks, edgeIds, keys) => {
          const nodes: PipeNode[] = streams.map((records, i) => ({ id: "s" + i, kind: "source", config: { records } }));
          nodes.push({ id: "u", kind: "union", config: {} }, { id: "out", kind: "output", config: { name: "o", shape: "records" } });
          // Parallel edges from the same source are allowed and counted twice.
          const incoming: PipeEdge[] = picks.map((p, i) => ({ id: edgeIds[i] as string, source: "s" + (p % streams.length), target: "u" }));
          const graph = graphOf(permute(nodes, keys), permute([...incoming, { id: "z-out", source: "u", target: "out" }], keys));
          const result = executePipe(graph);
          expect(result.errors).toEqual([]);
          const output = result.output as Record[];
          const expectedLength = incoming.reduce((n, e) => n + (streams[Number(e.source.slice(1))] as Record[]).length, 0);
          expect(output.length).toBe(expectedLength);
          expect(result.nodeTraces.u?.inCount).toBe(expectedLength);
          // Concatenated by ascending incoming edge id.
          const ordered = incoming.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          const expected = ordered.flatMap((e) => streams[Number(e.source.slice(1))] as Record[]);
          expect(output).toEqual(expected);
        },
      ),
      200,
    );
  });

  // Feature: hexpipes-core, Property 8: Serialization round-trip and execution equivalence
  it("Property 8: deserializePipe(serializePipe(g)) is Deep_Equal to g, re-serializes byte-identically, and executes identically", () => {
    check(
      "Feature: hexpipes-core, Property 8",
      fc.property(genGraphWithParams(), ({ graph, params }) => {
        const text = serializePipe(graph);
        const parsed = deserializePipe(text);
        if (!parsed.ok) throw new Error("deserialize failed: " + JSON.stringify(parsed.error));
        assertDeepEqual(parsed.graph, graph, "round-tripped graph");
        expect(serializePipe(parsed.graph)).toBe(text);
        expect(validateGraph(parsed.graph)).toEqual([]);
        assertDeepEqual(comparable(executePipe(parsed.graph, params)), comparable(executePipe(graph, params)), "round-trip execution");
      }),
    );
  });

  // Feature: hexpipes-core, Property 9: Input schema soundness
  it("Property 9: every param node appears in inputSchema with exact type, default, description, and enum; keys sorted; no extras", () => {
    check(
      "Feature: hexpipes-core, Property 9",
      fc.property(genValidGraph({ maxSteps: 2 }), (graph) => {
        const schema = deriveInputSchema(graph);
        const params = graph.nodes.filter((n): n is ParamNode => n.kind === "param");
        expect(schema.type).toBe("object");
        expect(schema.additionalProperties).toBe(false);
        const keys = Object.keys(schema.properties);
        expect(keys).toEqual(params.map((p) => p.config.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
        for (const p of params) {
          expect(Object.prototype.hasOwnProperty.call(schema.properties, p.config.name)).toBe(true);
          const prop = schema.properties[p.config.name];
          if (!prop) throw new Error("missing property " + p.config.name);
          expect(prop.type).toBe(p.config.type);
          expect(Object.is(prop.default, p.config.default)).toBe(true);
          expect(prop.description).toBe(p.config.description);
          if (p.config.enum) {
            expect(prop.enum).toEqual(p.config.enum);
            expect(prop.enum).not.toBe(p.config.enum); // copied, not aliased
            expect(prop.enum?.includes(prop.default)).toBe(true);
          } else {
            expect("enum" in prop).toBe(false);
          }
          expect(typeof prop.default).toBe(prop.type);
        }
        assertDeepEqual(compile(graph).inputSchema, schema, "compiled inputSchema");
      }),
    );
  });

  // Feature: hexpipes-core, Property 10: Codegen determinism
  it("Property 10: compiling the same graph (or a structural clone) twice yields byte-identical files", () => {
    check(
      "Feature: hexpipes-core, Property 10",
      fc.property(genValidGraph(), (graph) => {
        const a = compile(graph);
        const b = compile(JSON.parse(serializePipe(graph)) as PipeGraph);
        const c = compile(graph);
        for (const key of Object.keys(a.files) as (keyof CompiledMcpArtifact["files"])[]) {
          expect(b.files[key].name).toBe(a.files[key].name);
          expect(b.files[key].contents).toBe(a.files[key].contents);
          expect(c.files[key].contents).toBe(a.files[key].contents);
        }
        expect(b.zipManifest).toEqual(a.zipManifest);
        expect(a.zipManifest.map((f) => f.contents)).toEqual([
          a.files.standaloneServer.contents,
          a.files.pipeJson.contents,
          a.files.kiroMcpSnippet.contents,
          a.files.powerMd.contents,
          a.files.powerMcpJson.contents,
        ]);
      }),
    );
  });

  // Feature: hexpipes-core, Property 11: Browser-to-MCP output parity
  it(
    "Property 11: the compiled standalone .mjs, imported as a data: module, returns output Deep_Equal to executePipe",
    async () => {
      await checkAsync(
        "Feature: hexpipes-core, Property 11",
        fc.asyncProperty(genGraphWithParams(), async ({ graph, params }) => {
          const artifact = compile(graph);
          const server = await importSource<ServerModule>(artifact.files.standaloneServer.contents);
          const expected = executePipe(graph, params);

          assertDeepEqual(server.GRAPH, graph, "embedded GRAPH");
          assertDeepEqual(server.INPUT_SCHEMA, deriveInputSchema(graph), "embedded INPUT_SCHEMA");
          const actual = server.runPipe(server.GRAPH, params);
          assertDeepEqual(actual.output, expected.output, "compiled runner output");
          assertDeepEqual(comparable(actual), comparable(expected), "compiled runner result");
          // The in-process pure runner agrees too (no clock -> durationMs 0).
          assertDeepEqual(comparable(runPipe(graph, params)), comparable(expected), "in-process runPipe");

          // The same answer over the MCP tools/call path, as JSON text.
          const args: RuntimeParams = {};
          for (const key of Object.keys(params)) defineKey(args, key, params[key] as string | number | boolean);
          const response = server.handleMcpMessage({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: server.TOOL_NAME, arguments: args },
          });
          const content = response?.result?.content?.[0]?.text;
          if (content === undefined) throw new Error("tools/call returned no text content");
          if (expected.errors.length === 0) {
            expect(response?.result?.isError).toBeUndefined();
            assertDeepEqual(JSON.parse(content) as Json, JSON.parse(JSON.stringify(expected.output)) as Json, "tools/call output");
          } else {
            expect(response?.result?.isError).toBe(true);
          }

          // The browser-safe extracted runner module is equivalent.
          const runnerOnly = await importSource<ServerModule>(extractRunnerModule(artifact.files.standaloneServer.contents));
          assertDeepEqual(runnerOnly.runPipe(runnerOnly.GRAPH, params).output, expected.output, "extracted runner output");
        }),
      );
    },
  );
});

describe("fast-check properties (Feature: yahoo-pipes-importer)", () => {
  const word = fc.constantFrom("git", "Git", "svn", "hiring", "a", "");
  const genStory = fc.record({ title: fc.array(word, { maxLength: 3 }).map((w) => w.join(" ")), points: fc.integer({ min: 0, max: 20 }) });
  const text = (value: string) => ({ type: "text", value });
  const genRule = fc.oneof(
    fc.record({
      field: fc.constant(text("item.title")),
      op: fc.constantFrom("contains", "doesnotcontain", "is", "isnot", "matches").map(text),
      value: word.map(text),
    }),
    fc.record({
      field: fc.constant(text("item.points")),
      op: fc.constantFrom("greater", "greaterorequal", "less", "lessorequal", "is", "isnot").map(text),
      value: fc.integer({ min: 0, max: 20 }).map((n) => text(String(n))),
    }),
  );
  const pipeFor = (mode: string, combine: string, rules: unknown[]) => ({
    modules: [
      { type: "fetch", id: "sw-1", conf: { URL: text("http://example.com/rss") } },
      { type: "filter", id: "sw-2", conf: { MODE: text(mode), COMBINE: text(combine), RULE: rules } },
      { type: "output", id: "_OUTPUT", conf: {} },
    ],
    wires: [
      { id: "_w1", src: { id: "_OUTPUT", moduleid: "sw-1" }, tgt: { id: "_INPUT", moduleid: "sw-2" } },
      { id: "_w2", src: { id: "_OUTPUT", moduleid: "sw-2" }, tgt: { id: "_INPUT", moduleid: "_OUTPUT" } },
    ],
  });

  it("Property 12: Yahoo! Pipes block mode (De Morgan) keeps exactly the records permit mode drops; import is deterministic", () => {
    check(
      "Feature: yahoo-pipes-importer, Property 12",
      fc.property(
        fc.array(genStory, { maxLength: 12 }),
        fc.array(genRule, { minLength: 1, maxLength: 4 }),
        fc.constantFrom("and", "or"),
        (stories, rules, combine) => {
          const seeded = stories.map((s, i) => ({ ...s, idx: i }));
          const run = (mode: string): number[] => {
            const result = importYahooPipe(pipeFor(mode, combine, rules), { seedRecords: seeded });
            if (!result.ok) throw new Error(result.error.message);
            assertDeepEqual(importYahooPipe(pipeFor(mode, combine, rules), { seedRecords: seeded }), result, "repeat import");
            if (result.validationErrors.length > 0) throw new Error(JSON.stringify(result.validationErrors));
            const executed = executePipe(result.graph);
            if (executed.errors.length > 0) throw new Error(JSON.stringify(executed.errors));
            return (executed.output as { records: Record[] }).records.map((r) => r.idx as number);
          };
          const permitted = run("permit");
          const blocked = run("block");
          assertDeepEqual([...permitted, ...blocked].sort((a, b) => a - b), seeded.map((s) => s.idx), "permit + block partition");
        },
      ),
    );
  });
});
