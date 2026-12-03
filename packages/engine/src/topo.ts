// Deterministic topological order and canonical cycle extraction.
import type { PipeGraph } from "./types.js";
import { compareStrings } from "./json.js";

/** Sorted adjacency over known node ids; edges with unknown endpoints are ignored. */
function buildAdjacency(graph: PipeGraph): { ids: string[]; adj: Map<string, string[]> } {
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) adj.set(node.id, []);
  for (const edge of graph.edges) {
    const targets = adj.get(edge.source);
    if (targets && adj.has(edge.target)) targets.push(edge.target);
  }
  for (const targets of adj.values()) targets.sort(compareStrings);
  return { ids: [...adj.keys()].sort(compareStrings), adj };
}

function insertSorted(list: string[], value: string): void {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareStrings(list[mid] as string, value) < 0) lo = mid + 1;
    else hi = mid;
  }
  list.splice(lo, 0, value);
}

/**
 * Kahn's algorithm, always taking the lexicographically smallest ready id.
 * The result depends only on the node and edge sets, never on array order.
 * For a cyclic graph the result is shorter than `graph.nodes`.
 */
export function kahnSort(graph: PipeGraph): string[] {
  const { ids, adj } = buildAdjacency(graph);
  const indegree = new Map<string, number>();
  for (const id of ids) indegree.set(id, 0);
  for (const targets of adj.values()) {
    for (const target of targets) indegree.set(target, (indegree.get(target) as number) + 1);
  }
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift() as string;
    order.push(id);
    for (const next of adj.get(id) as string[]) {
      const remaining = (indegree.get(next) as number) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) insertSorted(ready, next);
    }
  }
  return order;
}

/** Iterative Tarjan SCC. Returns node id -> component number. */
function tarjanScc(ids: string[], adj: Map<string, string[]>): Map<string, number> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const component = new Map<string, number>();
  let counter = 0;
  let componentCount = 0;
  for (const root of ids) {
    if (index.has(root)) continue;
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    const work: { node: string; next: number }[] = [{ node: root, next: 0 }];
    while (work.length > 0) {
      const frame = work[work.length - 1] as { node: string; next: number };
      const neighbors = adj.get(frame.node) as string[];
      if (frame.next < neighbors.length) {
        const w = neighbors[frame.next] as string;
        frame.next++;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          work.push({ node: w, next: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(w) as number));
        }
        continue;
      }
      work.pop();
      if (low.get(frame.node) === index.get(frame.node)) {
        let member: string;
        do {
          member = stack.pop() as string;
          onStack.delete(member);
          component.set(member, componentCount);
        } while (member !== frame.node);
        componentCount++;
      }
      const parent = work[work.length - 1];
      if (parent) {
        low.set(parent.node, Math.min(low.get(parent.node) as number, low.get(frame.node) as number));
      }
    }
  }
  return component;
}

/** True when `target` is reachable from `start` via edges inside the component, avoiding `blocked`. */
function canReachAvoiding(
  start: string,
  target: string,
  adj: Map<string, string[]>,
  inComponent: (id: string) => boolean,
  blocked: Set<string>,
): boolean {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const next of adj.get(node) as string[]) {
      if (next === target) return true;
      if (!seen.has(next) && !blocked.has(next) && inComponent(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/**
 * Returns the canonical closed cycle (first id === last id), or null when the
 * graph is acyclic. Self-loops win first (smallest id). Otherwise the result
 * is the lexicographically smallest cycle normalized to start at its smallest
 * id: Tarjan SCC finds the smallest id `m` on any cycle, then a greedy walk
 * takes the smallest neighbor that can still return to `m` without repeating
 * a node. The choice depends only on node and edge sets, not array order.
 */
export function detectCycle(graph: PipeGraph): string[] | null {
  const { ids, adj } = buildAdjacency(graph);
  const selfLoops = ids.filter((id) => (adj.get(id) as string[]).includes(id));
  if (selfLoops.length > 0) {
    const id = selfLoops[0] as string;
    return [id, id];
  }
  const component = tarjanScc(ids, adj);
  const sizes = new Map<number, number>();
  for (const c of component.values()) sizes.set(c, (sizes.get(c) ?? 0) + 1);
  const start = ids.find((id) => (sizes.get(component.get(id) as number) as number) > 1);
  if (start === undefined) return null;
  const startComponent = component.get(start);
  const inComponent = (id: string): boolean => component.get(id) === startComponent;
  const path = [start];
  const visited = new Set<string>([start]);
  let current = start;
  for (;;) {
    const neighbors = adj.get(current) as string[];
    if (current !== start && neighbors.includes(start)) {
      path.push(start);
      return path;
    }
    let chosen: string | undefined;
    for (const next of neighbors) {
      if (visited.has(next) || !inComponent(next)) continue;
      if (canReachAvoiding(next, start, adj, inComponent, visited)) {
        chosen = next;
        break;
      }
    }
    if (chosen === undefined) return null; // unreachable for a nontrivial SCC
    path.push(chosen);
    visited.add(chosen);
    current = chosen;
  }
}

export function formatCycleMessage(path: string[]): string {
  return "Cycle detected: " + path.join(" -> ");
}
