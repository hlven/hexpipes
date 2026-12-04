// Per-kind defaults, labels, and the one-line config summaries on node modules.
import type { Json, NodeKind, PipeGraph, PipeNode, Predicate } from '@hexpipes/engine';

export type KindMeta = {
  kind: NodeKind;
  label: string;
  hint: string;
  group: 'Inputs' | 'Operators' | 'Output';
  hasInput: boolean;
  hasOutput: boolean;
};

export const KIND_META: { [K in NodeKind]: KindMeta } = {
  source: { kind: 'source', label: 'Source', hint: 'Emit JSON records', group: 'Inputs', hasInput: false, hasOutput: true },
  param: { kind: 'param', label: 'Param', hint: 'Typed tool argument', group: 'Inputs', hasInput: false, hasOutput: true },
  filter: { kind: 'filter', label: 'Filter', hint: 'Keep matching records', group: 'Operators', hasInput: true, hasOutput: true },
  transform: { kind: 'transform', label: 'Transform', hint: 'Reshape fields', group: 'Operators', hasInput: true, hasOutput: true },
  dedupe: { kind: 'dedupe', label: 'Dedupe', hint: 'One record per key', group: 'Operators', hasInput: true, hasOutput: true },
  sort: { kind: 'sort', label: 'Sort', hint: 'Order and limit', group: 'Operators', hasInput: true, hasOutput: true },
  group: { kind: 'group', label: 'Group', hint: 'Aggregate by key', group: 'Operators', hasInput: true, hasOutput: true },
  union: { kind: 'union', label: 'Union', hint: 'Merge streams', group: 'Operators', hasInput: true, hasOutput: true },
  output: { kind: 'output', label: 'Output', hint: 'Tool result', group: 'Output', hasInput: true, hasOutput: false },
};

export const TRAY_GROUPS: { title: KindMeta['group']; kinds: NodeKind[] }[] = [
  { title: 'Inputs', kinds: ['source', 'param'] },
  { title: 'Operators', kinds: ['filter', 'transform', 'dedupe', 'sort', 'group', 'union'] },
  { title: 'Output', kinds: ['output'] },
];

/** Smallest `${prefix}-${n}` id not already used. */
export function uniqueId(prefix: string, taken: Set<string>): string {
  for (let n = 1; ; n++) {
    const id = prefix + '-' + n;
    if (!taken.has(id)) return id;
  }
}

function uniqueParamName(graph: PipeGraph): string {
  const names = new Set(graph.nodes.filter((n) => n.kind === 'param').map((n) => (n.kind === 'param' ? n.config.name : '')));
  for (let n = 1; ; n++) {
    const name = 'param' + n;
    if (!names.has(name)) return name;
  }
}

/** A node of `kind` with a valid default config. */
export function createNode(kind: NodeKind, graph: PipeGraph, position: { x: number; y: number }): PipeNode {
  const id = uniqueId(kind, new Set(graph.nodes.map((n) => n.id)));
  const pos = { x: Math.round(position.x), y: Math.round(position.y) };
  switch (kind) {
    case 'source':
      return {
        id,
        kind,
        position: pos,
        config: {
          records: [
            { id: 1, title: 'First sample record', score: 12 },
            { id: 2, title: 'Second sample record', score: 7 },
            { id: 3, title: 'Third sample record', score: 21 },
          ],
        },
      };
    case 'param':
      return {
        id,
        kind,
        position: pos,
        config: { name: uniqueParamName(graph), type: 'string', default: '', description: 'New parameter' },
      };
    case 'filter':
      return { id, kind, position: pos, config: { combinator: 'and', predicates: [{ field: 'id', op: 'exists' }] } };
    case 'transform':
      return { id, kind, position: pos, config: { operations: [] } };
    case 'dedupe':
      return { id, kind, position: pos, config: { field: 'id', keep: 'first' } };
    case 'sort':
      return { id, kind, position: pos, config: { field: 'id', direction: 'asc' } };
    case 'group':
      return { id, kind, position: pos, config: { by: 'id', aggregations: [{ as: 'count', kind: 'count' }] } };
    case 'union':
      return { id, kind, position: pos, config: {} };
    case 'output':
      return { id, kind, position: pos, config: { name: graph.id || 'output', shape: 'records' } };
  }
}

const OP_SYMBOL: { [op: string]: string } = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'has',
  not_contains: 'lacks',
  regex: '~',
  in: 'in',
};

export function formatJsonInline(value: Json | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function formatPredicate(p: Predicate): string {
  if (p.op === 'exists') return p.field + ' exists';
  if (p.op === 'not_exists') return p.field + ' missing';
  return p.field + ' ' + (OP_SYMBOL[p.op] ?? p.op) + ' ' + formatJsonInline(p.value);
}

function plural(n: number, word: string): string {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

/** One compact line describing a node's config. */
export function summarizeNode(node: PipeNode): string {
  switch (node.kind) {
    case 'source':
      return Array.isArray(node.config.records) ? plural(node.config.records.length, 'record') + ' inline' : 'records';
    case 'param': {
      const c = node.config;
      return c.name + ': ' + c.type + ' = ' + JSON.stringify(c.default);
    }
    case 'filter': {
      const preds = Array.isArray(node.config.predicates) ? node.config.predicates : [];
      if (preds.length === 0) return 'pass everything';
      const first = formatPredicate(preds[0] as Predicate);
      return preds.length === 1 ? first : first + '  ' + node.config.combinator + ' ' + (preds.length - 1) + ' more';
    }
    case 'transform': {
      const ops = Array.isArray(node.config.operations) ? node.config.operations : [];
      if (ops.length === 0) return 'pass through';
      return ops.map((o) => o.op).join(' · ');
    }
    case 'dedupe':
      return 'by ' + node.config.field + ', keep ' + node.config.keep;
    case 'sort': {
      const c = node.config;
      return c.field + ' ' + c.direction + (c.limit !== undefined ? ', top ' + c.limit : '');
    }
    case 'group': {
      const aggs = Array.isArray(node.config.aggregations) ? node.config.aggregations : [];
      return 'by ' + node.config.by + ' · ' + plural(aggs.length, 'aggregate');
    }
    case 'union':
      return 'concat by wire id';
    case 'output':
      return node.config.name + ' · ' + node.config.shape;
  }
}

/** Parses a typed value from a text field: JSON numbers, booleans, null and arrays; otherwise the raw string. */
export function parseLooseValue(text: string): Json {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  if (/^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)$/.test(trimmed) || /^[[{"]/.test(trimmed)) {
    try {
      return JSON.parse(trimmed) as Json;
    } catch {
      return text;
    }
  }
  return text;
}
