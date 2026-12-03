import type { PipeEdge, PipeGraph, PipeNode, Record } from "../src/index.js";

export const ISSUES: Record[] = [
  { id: 1, title: "Crash on start", state: "open", priority: 3, labels: [{ name: "bug" }], user: { login: "ana" } },
  { id: 2, title: "Add dark mode", state: "open", priority: 1, labels: [{ name: "feature" }], user: { login: "bo" } },
  { id: 3, title: "Crash on save", state: "closed", priority: 5, labels: [{ name: "bug" }], user: { login: "ana" } },
  { id: 4, title: "Typo in docs", state: "open", priority: 1, labels: [], user: { login: "cy" } },
  { id: 2, title: "Add dark mode (dup)", state: "open", priority: 2, labels: [{ name: "feature" }], user: { login: "bo" } },
];

export function graphOf(nodes: PipeNode[], edges: PipeEdge[], id = "test-pipe"): PipeGraph {
  return { version: 1, id, name: "Test pipe", description: "A pipe used in tests", nodes, edges };
}

export function edge(id: string, source: string, target: string): PipeEdge {
  return { id, source, target };
}

/** source -> filter(state == {{state}}) -> dedupe(id) -> sort(priority desc, limit {{limit}}) -> output(summary) */
export function triageGraph(): PipeGraph {
  return graphOf(
    [
      { id: "src", kind: "source", config: { records: ISSUES } },
      {
        id: "p-state",
        kind: "param",
        config: { name: "state", type: "string", default: "open", description: "Issue state", enum: ["open", "closed"] },
      },
      { id: "p-limit", kind: "param", config: { name: "limit", type: "number", default: 10, description: "Max issues" } },
      {
        id: "filter-1",
        kind: "filter",
        config: { combinator: "and", predicates: [{ field: "state", op: "eq", value: "{{state}}" }] },
      },
      { id: "dedupe-1", kind: "dedupe", config: { field: "id", keep: "first" } },
      { id: "sort-1", kind: "sort", config: { field: "priority", direction: "desc", limit: "{{limit}}" as unknown as number } },
      { id: "out", kind: "output", config: { name: "triage", shape: "summary", metadata: { state: "{{state}}" } } },
    ],
    [edge("e1", "src", "filter-1"), edge("e2", "filter-1", "dedupe-1"), edge("e3", "dedupe-1", "sort-1"), edge("e4", "sort-1", "out")],
    "github-issue-triage",
  );
}

/** Recursively freezes a value so any mutation throws in strict mode. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze((value as { [k: string]: unknown })[key]);
    Object.freeze(value);
  }
  return value;
}
