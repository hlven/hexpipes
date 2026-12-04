// PipeGraph v1 type model for @hexpipes/engine.
// This module is part of the embeddable runner (see scripts/bundle-runner.mjs):
// keep runtime values free of side effects and top-level names unique.

/** A JSON value. */
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/** A JSON object value flowing through the graph. */
export type Record = { [key: string]: Json };

/** An ordered array of Records. */
export type RecordStream = Record[];

export const NODE_KINDS = [
  "source",
  "param",
  "filter",
  "transform",
  "dedupe",
  "sort",
  "group",
  "union",
  "output",
] as const;

export type NodeKind = (typeof NODE_KINDS)[number];

export type CanvasPosition = { x: number; y: number };

export type PipeEdge = {
  id: string;
  /** Source node id. */
  source: string;
  /** Target node id. */
  target: string;
};

type NodeBase = { id: string; position?: CanvasPosition };

export const PARAM_TYPES = ["string", "number", "boolean"] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
export type ParamValue = string | number | boolean;

export type LiveGithubIssuesSource = {
  kind: "github-issues";
  /** Literal `owner/repo` (two validated segments; no templates or URLs). */
  repo: string;
  /** Max non-PR open issues kept from the first API page (1-100, default 30). */
  limit?: number;
};

export type SourceNode = NodeBase & {
  kind: "source";
  config: { records: Record[]; live?: LiveGithubIssuesSource };
};

export type ParamNode = NodeBase & {
  kind: "param";
  config: {
    name: string;
    type: ParamType;
    default: ParamValue;
    description: string;
    enum?: ParamValue[];
  };
};

export const PREDICATE_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "not_contains",
  "regex",
  "in",
  "exists",
  "not_exists",
] as const;

export type PredicateOp = (typeof PREDICATE_OPS)[number];

export type Predicate = {
  /** Field_Path of the value under test. */
  field: string;
  op: PredicateOp;
  /** Required for every op except `exists` / `not_exists`. */
  value?: Json;
};

export type Combinator = "and" | "or";

export type FilterNode = NodeBase & {
  kind: "filter";
  config: { combinator: Combinator; predicates: Predicate[] };
};

export const MATH_OPS = [
  "add",
  "sub",
  "mul",
  "div",
  "mod",
  "round",
  "floor",
  "ceil",
  "abs",
  "min",
  "max",
] as const;

export type MathOp = (typeof MATH_OPS)[number];

/** Structured math tree; operands are field paths, literals, or nested exprs. */
export type MathOperand =
  | { kind: "field"; path: string }
  | { kind: "literal"; value: number }
  | { kind: "expr"; expr: MathExpr };

export type MathExpr = { op: MathOp; operands: MathOperand[] };

export const TRANSFORM_OP_NAMES = [
  "pick",
  "omit",
  "rename",
  "template",
  "math",
  "lowercase",
  "uppercase",
  "coalesce",
  "parseNumber",
] as const;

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

export type TransformNode = NodeBase & {
  kind: "transform";
  config: { operations: TransformOp[] };
};

export type DedupeNode = NodeBase & {
  kind: "dedupe";
  config: { field: string; keep: "first" | "last" };
};

export type SortDirection = "asc" | "desc";
export type SortSlice = "head" | "tail";

export type SortNode = NodeBase & {
  kind: "sort";
  config: { field: string; direction: SortDirection; limit?: number; slice?: SortSlice };
};

export const AGG_KINDS = [
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "first",
  "collect",
] as const;

export type AggKind = (typeof AGG_KINDS)[number];

export type Aggregation = {
  /** Output field path. */
  as: string;
  kind: AggKind;
  /** Required for every kind except `count`. */
  field?: string;
};

export type GroupNode = NodeBase & {
  kind: "group";
  config: { by: string; aggregations: Aggregation[] };
};

export type UnionNode = NodeBase & {
  kind: "union";
  /** No config fields; ordering is by incoming edge id. */
  config: { [key: string]: never };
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

export type PipeNode =
  | SourceNode
  | ParamNode
  | FilterNode
  | TransformNode
  | DedupeNode
  | SortNode
  | GroupNode
  | UnionNode
  | OutputNode;

export type PipeGraph = {
  version: 1;
  id: string;
  name: string;
  description: string;
  nodes: PipeNode[];
  edges: PipeEdge[];
};

/** Runtime values for param nodes, keyed by param `name`. */
export type RuntimeParams = { [name: string]: ParamValue };

export const SAMPLE_SIZE = 5;

export type NodeTrace = {
  nodeId: string;
  inCount: number;
  outCount: number;
  /** max(0, inCount - outCount) */
  droppedCount: number;
  /** Excluded from determinism and parity comparisons. */
  durationMs: number;
  /** First SAMPLE_SIZE input records. */
  sampleIn: Record[];
  /** First SAMPLE_SIZE output records. */
  sampleOut: Record[];
  /** Full output record stream. */
  records: Record[];
};

export type EdgeTrace = {
  edgeId: string;
  recordCount: number;
  records: Record[];
};

export type ValidationErrorCode =
  | "UNKNOWN_NODE_KIND"
  | "DUPLICATE_NODE_ID"
  | "DUPLICATE_EDGE_ID"
  | "DANGLING_EDGE"
  | "OUTPUT_COUNT"
  | "INVALID_INPUT_PORT"
  | "INPUT_ARITY"
  | "INVALID_CONFIG"
  | "CYCLE_DETECTED"
  | "INVALID_REGEX"
  | "DUPLICATE_PARAM_NAME"
  | "UNKNOWN_PARAM"
  | "PARAM_TYPE_MISMATCH"
  | "PARAM_ENUM_MISMATCH"
  | "NODE_RUNTIME_ERROR";

export type ValidationError = {
  code: ValidationErrorCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
  /** Set only for CYCLE_DETECTED; closed: first === last. */
  cyclePath?: string[];
};

export type CycleError = ValidationError & {
  code: "CYCLE_DETECTED";
  cyclePath: string[];
};

export type ExecutionResult = {
  output: Json | null;
  /** Executed topological order of node ids. */
  order: string[];
  nodeTraces: { [nodeId: string]: NodeTrace };
  edgeTraces: { [edgeId: string]: EdgeTrace };
  errors: ValidationError[];
};

/** Serializer errors are distinct from graph validation errors. */
export type SerializeError =
  | { code: "PARSE_ERROR"; message: string }
  | { code: "UNSUPPORTED_VERSION"; message: string; found: unknown };

export type DeserializeResult =
  | { ok: true; graph: PipeGraph }
  | { ok: false; error: SerializeError };

export type JsonSchemaProperty = {
  type: ParamType;
  default: ParamValue;
  description: string;
  enum?: ParamValue[];
};

export type JsonSchemaObject = {
  type: "object";
  properties: { [name: string]: JsonSchemaProperty };
  additionalProperties: false;
};

export type CompiledFile = { name: string; contents: string };

export type CompiledMcpArtifact = {
  /** Keyed by role for deterministic, byte-stable emission. */
  files: {
    /** `<pipe-id>-mcp.mjs` */
    standaloneServer: CompiledFile;
    /** `<pipe-id>.hexpipe.json` */
    pipeJson: CompiledFile;
    /** `.kiro/settings/mcp.json` */
    kiroMcpSnippet: CompiledFile;
    /** `power/POWER.md` */
    powerMd: CompiledFile;
    /** `power/mcp.json` */
    powerMcpJson: CompiledFile;
  };
  /** Ordered manifest the Studio uses to build the downloadable zip. */
  zipManifest: { path: string; contents: string }[];
  inputSchema: JsonSchemaObject;
  toolName: string;
};

export type CompileResult =
  | { ok: true; artifact: CompiledMcpArtifact }
  | { ok: false; errors: ValidationError[] };

export type ParityReport =
  | { parity: true; outputHash: string }
  | { parity: false; firstDifferingPath: string };
