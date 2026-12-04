// Public API of @hexpipes/engine.
export type {
  AggKind,
  Aggregation,
  CanvasPosition,
  Combinator,
  CompiledFile,
  CompiledMcpArtifact,
  CompileResult,
  CycleError,
  DedupeNode,
  DeserializeResult,
  EdgeTrace,
  ExecutionResult,
  FilterNode,
  GroupNode,
  Json,
  JsonSchemaObject,
  JsonSchemaProperty,
  LiveGithubIssuesSource,
  MathExpr,
  MathOp,
  MathOperand,
  NodeKind,
  NodeTrace,
  OutputNode,
  OutputShape,
  ParamNode,
  ParamType,
  ParamValue,
  ParityReport,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Predicate,
  PredicateOp,
  Record,
  RecordStream,
  RuntimeParams,
  SerializeError,
  SortDirection,
  SortNode,
  SortSlice,
  SourceNode,
  TransformNode,
  TransformOp,
  UnionNode,
  ValidationError,
  ValidationErrorCode,
} from "./types.js";
export {
  AGG_KINDS,
  MATH_OPS,
  NODE_KINDS,
  PARAM_TYPES,
  PREDICATE_OPS,
  SAMPLE_SIZE,
  TRANSFORM_OP_NAMES,
} from "./types.js";

export { cmp, compareStrings, deepEqual, hashJson, stableStringify } from "./json.js";
export { deleteFieldPath, getFieldPath, setFieldPath } from "./paths.js";
export { MAX_REGEX_LENGTH, RegexCache, compileRegexGuarded, evaluatePredicate } from "./predicate.js";
export type { RegexCompileResult } from "./predicate.js";
export { collectParamRefs, nodeParamRefs, resolveNodeConfig, resolveParamRefs } from "./interpolate.js";
export { detectCycle, formatCycleMessage, kahnSort } from "./topo.js";
export { GRAPH_ID_PATTERN, validateGraph } from "./validate.js";

export { filterRecords } from "./operators/filter.js";
export { transformRecords } from "./operators/transform.js";
export { dedupeRecords } from "./operators/dedupe.js";
export { sortRecords } from "./operators/sort.js";
export { groupRecords } from "./operators/group.js";
export { unionRecords } from "./operators/union.js";
export { buildOutput } from "./operators/output.js";

export { runPipe } from "./runner.js";
export { executePipe } from "./execute.js";
export { deriveInputSchema } from "./schema.js";
export { deserializePipe, serializePipe } from "./serialize.js";
export { RUNNER_SOURCE } from "./runner.source.js";
export {
  SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  compileStandaloneMcpServer,
  toolNameFor,
} from "./compile.js";
export { compareOutputs, extractMcpSessionModule, extractRunnerModule, parityCheck } from "./parity.js";
export { CLASSIC_2008_YAHOO_PIPE_JSON, importYahooPipe, isYahooPipeJson } from "./yahoo.js";
export type { YahooImportErrorCode, YahooImportOptions, YahooImportReport, YahooImportResult } from "./yahoo.js";
export {
  DEFAULT_GITHUB_LIVE_LIMIT,
  MAX_GITHUB_LIVE_LIMIT,
  deriveGithubIssuePriority,
  githubIssuesApiUrl,
  isValidGithubRepo,
  normalizeGithubIssue,
  normalizeGithubIssuesResponse,
} from "./github.js";
