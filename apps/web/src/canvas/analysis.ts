// Derived canvas facts: lineage for hover highlighting and error marks.
import type { PipeGraph, ValidationError } from '@hexpipes/engine';

export type Focus = { type: 'node' | 'edge'; id: string } | null;
export type Lineage = { nodes: Set<string>; edges: Set<string> };

function walk(graph: PipeGraph, start: string, forward: boolean, out: Lineage): void {
  const stack = [start];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    out.nodes.add(id);
    for (const edge of graph.edges) {
      if ((forward ? edge.source : edge.target) !== id) continue;
      out.edges.add(edge.id);
      stack.push(forward ? edge.target : edge.source);
    }
  }
}

/** Every node and wire upstream and downstream of the focused node or wire. */
export function lineageOf(graph: PipeGraph, focus: Focus): Lineage | null {
  if (!focus) return null;
  const out: Lineage = { nodes: new Set(), edges: new Set() };
  if (focus.type === 'node') {
    if (!graph.nodes.some((n) => n.id === focus.id)) return null;
    walk(graph, focus.id, false, out);
    walk(graph, focus.id, true, out);
  } else {
    const edge = graph.edges.find((e) => e.id === focus.id);
    if (!edge) return null;
    out.edges.add(edge.id);
    walk(graph, edge.source, false, out);
    walk(graph, edge.target, true, out);
  }
  return out;
}

export type ErrorMarks = { nodes: Set<string>; edges: Set<string> };

/** Nodes and wires named by validation errors, including every hop of a cycle path. */
export function errorMarks(graph: PipeGraph, errors: ValidationError[], extraCycle: string[] | null = null): ErrorMarks {
  const marks: ErrorMarks = { nodes: new Set(), edges: new Set() };
  const markCycle = (path: string[]) => {
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as string;
      const b = path[i + 1] as string;
      marks.nodes.add(a);
      for (const edge of graph.edges) if (edge.source === a && edge.target === b) marks.edges.add(edge.id);
    }
  };
  for (const error of errors) {
    if (error.nodeId) marks.nodes.add(error.nodeId);
    if (error.edgeId) marks.edges.add(error.edgeId);
    if (error.cyclePath) markCycle(error.cyclePath);
  }
  if (extraCycle) markCycle(extraCycle);
  return marks;
}
