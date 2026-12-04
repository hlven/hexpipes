// Shared adversarial fast-check arbitraries for the HEXPIPES property tests.
//
// Design notes:
// - Every graph from `genValidGraph` is meant to pass `validateGraph` with zero
//   errors; the properties assert this, so a generator bug fails loudly.
// - Values are chosen to hit edge cases: missing vs stored null, -0, zero
//   divisors, huge/tiny doubles, regex metacharacters, `{{token}}` look-alikes
//   inside data, `__proto__`/`constructor` as keys, node ids, and param names,
//   empty record arrays, fan-out (diamonds), parallel edges, and unions.
// - Objects keyed by user-controlled strings are built with `defineKey` so a
//   `__proto__` key becomes an own property instead of a prototype change.
import fc from "fast-check";
import type {
  Aggregation,
  Json,
  MathExpr,
  MathOperand,
  OutputNode,
  ParamNode,
  ParamType,
  ParamValue,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Predicate,
  PredicateOp,
  Record,
  RuntimeParams,
  TransformOp,
} from "../src/index.js";
import { AGG_KINDS, PREDICATE_OPS, collectParamRefs } from "../src/index.js";

/** Own enumerable property, safe for `__proto__`. */
export function defineKey<T>(target: { [key: string]: T }, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

// ---------------------------------------------------------------------------
// Scalars, strings, records
// ---------------------------------------------------------------------------

/** Strings that stress regex, templating, prototype keys, casing, and unicode. */
export const ADVERSARIAL_STRINGS = [
  "",
  " ",
  "a",
  "A",
  "open",
  "closed",
  "bug",
  "BUG",
  "feature",
  "a.b",
  "0",
  "-0",
  "1e3",
  " 42 ",
  "NaN",
  "Infinity",
  "^$",
  ".*",
  "[",
  "(a|b)+",
  "\\",
  "\\d+",
  "$&",
  "$1",
  "{{state}}",
  "{{ limit }}",
  "{{user.login}}",
  "{{}}",
  "}}{{",
  "__proto__",
  "constructor",
  "toString",
  "\u2028\u2029",
  "\n\r\t",
  "\"quoted\"",
  "</script>",
  "*/",
  "${x}",
  "`tick`",
  "ß",
  "İ",
  "😀",
  "\uD800",
] as const;

export const genString: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...ADVERSARIAL_STRINGS) },
  { weight: 2, arbitrary: fc.string({ maxLength: 6 }) },
  { weight: 1, arbitrary: fc.fullUnicodeString({ maxLength: 4 }) },
);

export const genNumber: fc.Arbitrary<number> = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: -5, max: 5 }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(0, -0, 0.5, -2.25, 0.1, 1e21, -1e21, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE),
  },
  { weight: 1, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }) },
);

export const genScalar: fc.Arbitrary<Json> = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  genNumber,
  genString,
);

/**
 * Strings safe inside node configs: no `{{name}}` token, which would be an
 * UNKNOWN_PARAM reference there. (Record data keeps the token look-alikes.)
 */
export const genLiteralString: fc.Arbitrary<string> = genString.filter((s) => collectParamRefs(s).length === 0);

function makeJson(scalar: fc.Arbitrary<Json>): fc.Arbitrary<Json> {
  return fc.oneof(
    { weight: 4, arbitrary: scalar },
    { weight: 1, arbitrary: fc.array(scalar, { maxLength: 3 }) },
    {
      weight: 1,
      arbitrary: fc
        .array(fc.tuple(fc.constantFrom("k", "v", "0", "a.b", "__proto__"), scalar), { maxLength: 3 })
        .map((entries) => {
          const obj: { [key: string]: Json } = {};
          for (const [k, v] of entries) defineKey(obj, k, v);
          return obj;
        }),
    },
  );
}

/** Small nested JSON (arrays/objects of scalars) for record fields. */
export const genJson: fc.Arbitrary<Json> = makeJson(genScalar);

/** Small nested JSON for config values (predicate values, metadata): no param tokens. */
export const genConfigJson: fc.Arbitrary<Json> = makeJson(
  fc.oneof(fc.constant(null), fc.boolean(), genNumber, genLiteralString),
);

/**
 * Field paths used by predicates, sorts, dedupes, groups, and transforms. They
 * cover nesting, array indices, missing paths, literal-dot keys that a path
 * cannot reach, and prototype names that must not resolve.
 */
export const FIELD_PATHS = [
  "id",
  "n",
  "s",
  "tag",
  "user",
  "user.login",
  "user.age",
  "labels",
  "labels.0",
  "labels.0.name",
  "labels.1.name",
  "blob",
  "blob.k",
  "missing",
  "missing.deep",
  "a.b",
  "__proto__",
  "constructor",
  "0",
] as const;

export const genFieldPath: fc.Arbitrary<string> = fc.constantFrom(...FIELD_PATHS);

/** Paths whose values are usually numbers (or a non-number to force `null`). */
const NUMERIC_PATHS = ["n", "id", "user.age", "s", "missing", "labels.0"] as const;

/** One record: every key optional, so missing vs null is exercised everywhere. */
export const genRecord: fc.Arbitrary<Record> = fc
  .tuple(
    fc.record(
      {
        id: fc.integer({ min: 0, max: 4 }),
        n: fc.oneof(genNumber, fc.constant(null), genString),
        s: genString,
        tag: fc.constantFrom("bug", "feature", "BUG", "", null),
        user: fc.record(
          { login: genString, age: fc.oneof(fc.integer({ min: -1, max: 99 }), fc.constant(null), genString) },
          { requiredKeys: [] },
        ),
        labels: fc.array(fc.record({ name: genString }, { requiredKeys: [] }), { maxLength: 3 }),
        blob: genJson,
      },
      { requiredKeys: [] },
    ),
    // Keys that a dotted path cannot reach or that collide with prototype names.
    fc.option(fc.tuple(fc.constantFrom("a.b", "__proto__", "constructor", "", "0"), genScalar), { nil: undefined }),
  )
  .map(([base, extra]) => {
    const record: Record = {};
    for (const key of Object.keys(base)) defineKey(record, key, (base as { [key: string]: Json })[key] as Json);
    if (extra) defineKey(record, extra[0], extra[1]);
    return record;
  });

/** Record arrays, including the empty array, with frequent duplicate ids. */
export function genRecords(maxLength = 12): fc.Arbitrary<Record[]> {
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant([] as Record[]) },
    { weight: 6, arbitrary: fc.array(genRecord, { maxLength }) },
  );
}

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

/** Valid identifiers, including ones that shadow Object.prototype members. */
export const PARAM_NAMES = ["state", "limit", "q", "flag", "min_n", "_", "x9", "__proto__", "constructor", "toString"] as const;

export type ParamSpec = ParamNode["config"];

function valueArbFor(type: ParamType): fc.Arbitrary<ParamValue> {
  if (type === "boolean") return fc.boolean();
  if (type === "number") return fc.oneof(fc.integer({ min: -2, max: 10 }), fc.constantFrom(0, -0, 0.5, 3));
  return genString;
}

export const genParamSpec: fc.Arbitrary<ParamSpec> = fc
  .record({
    name: fc.constantFrom(...PARAM_NAMES),
    type: fc.constantFrom<ParamType>("string", "number", "boolean"),
    description: genString,
    hasEnum: fc.boolean(),

  })
  .chain(({ name, type, description, hasEnum }) =>
    fc
      .tuple(valueArbFor(type), fc.uniqueArray(valueArbFor(type), { minLength: 0, maxLength: 3, comparator: "SameValueZero" }))
      .map(([def, extra]) => {
        const spec: ParamSpec = { name, type, default: def, description };
        if (hasEnum) {
          const values = [def, ...extra.filter((v) => !Object.is(v, def) && v !== def)];
          spec.enum = values;
        }
        return spec;
      }),
  );

/** 0..3 uniquely named params. */
export const genParamSpecs: fc.Arbitrary<ParamSpec[]> = fc.uniqueArray(genParamSpec, {
  maxLength: 3,
  selector: (p) => p.name,
});

/** Valid runtime values for every param node of `graph` (some omitted to exercise defaults). */
export function genParams(graph: PipeGraph): fc.Arbitrary<RuntimeParams> {
  const params = graph.nodes.filter((n): n is ParamNode => n.kind === "param");
  return fc
    .tuple(
      ...params.map((p) =>
        fc.option(p.config.enum ? fc.constantFrom(...p.config.enum) : valueArbFor(p.config.type), { nil: undefined }),
      ),
    )
    .map((values) => {
      const out: RuntimeParams = {};
      values.forEach((value, i) => {
        if (value !== undefined) defineKey(out, (params[i] as ParamNode).config.name, value);
      });
      return out;
    });
}

// ---------------------------------------------------------------------------
// Config generators (param-aware)
// ---------------------------------------------------------------------------

function refTo(name: string): string {
  return "{{" + name + "}}";
}

/** A whole `{{name}}` token for a param of one of `types`, when one exists. */
function genParamRef(params: ParamSpec[], types: ParamType[]): fc.Arbitrary<string> | null {
  const names = params.filter((p) => types.includes(p.type)).map((p) => p.name);
  return names.length > 0 ? fc.constantFrom(...names).map(refTo) : null;
}

function withRef<T>(base: fc.Arbitrary<T>, ref: fc.Arbitrary<string> | null): fc.Arbitrary<T | string> {
  return ref ? fc.oneof({ weight: 3, arbitrary: base }, { weight: 1, arbitrary: ref }) : base;
}

/** Syntactically valid patterns that are full of metacharacters. */
export const SAFE_REGEXES = [
  "",
  "^",
  "$",
  "^$",
  ".",
  ".*",
  "^a",
  "B$",
  "\\d+",
  "[.*+?^${}()|[\\]\\\\]",
  "(x)?y",
  "a|b|^$",
  "\\.",
  "^\\s*$",
  "\\u2028",
  "(?:bug|BUG)",
  "[^a-z]",
  "\\{\\{.*\\}\\}",
  "😀",
] as const;

/** Every string ref in a predicate, including embedded tokens. */
function genEmbeddedRef(params: ParamSpec[]): fc.Arbitrary<string> | null {
  if (params.length === 0) return null;
  return fc
    .tuple(fc.constantFrom(...params.map((p) => p.name)), genString)
    .map(([name, text]) => text.replace(/[{}]/g, "") + "-" + refTo(name));
}

export function genPredicate(params: ParamSpec[] = []): fc.Arbitrary<Predicate> {
  const anyRef = genParamRef(params, ["string", "number", "boolean"]);
  const embedded = genEmbeddedRef(params);
  const value: fc.Arbitrary<Json> = fc.oneof(
    { weight: 4, arbitrary: genConfigJson },
    ...(anyRef ? [{ weight: 2, arbitrary: anyRef as fc.Arbitrary<Json> }] : []),
    ...(embedded ? [{ weight: 1, arbitrary: embedded as fc.Arbitrary<Json> }] : []),
  );
  return fc.record({ field: genFieldPath, op: fc.constantFrom<PredicateOp>(...PREDICATE_OPS) }).chain(({ field, op }) => {
    if (op === "exists" || op === "not_exists") {
      return fc.option(value, { nil: undefined }).map((v): Predicate => (v === undefined ? { field, op } : { field, op, value: v }));
    }
    if (op === "regex") {
      return fc.constantFrom(...SAFE_REGEXES).map((pattern): Predicate => ({ field, op, value: pattern }));
    }
    if (op === "in") {
      return fc.array(value, { maxLength: 4 }).map((list): Predicate => ({ field, op, value: list }));
    }
    return value.map((v): Predicate => ({ field, op, value: v }));
  });
}

export function genFilterConfig(params: ParamSpec[] = []): fc.Arbitrary<{ combinator: "and" | "or"; predicates: Predicate[] }> {
  return fc.record({
    combinator: fc.constantFrom<"and" | "or">("and", "or"),
    predicates: fc.array(genPredicate(params), { maxLength: 3 }),
  });
}

function genMathExpr(params: ParamSpec[]): fc.Arbitrary<MathExpr> {
  const numRef = genParamRef(params, ["number"]);
  const literal: fc.Arbitrary<MathOperand> = withRef(
    fc.oneof(fc.integer({ min: -3, max: 3 }), fc.constantFrom(0, -0, 0.5, 1e308, -1e308)),
    numRef,
  ).map((value) => ({ kind: "literal", value: value as number }));
  const fieldOperand: fc.Arbitrary<MathOperand> = fc
    .constantFrom(...NUMERIC_PATHS)
    .map((path) => ({ kind: "field", path }));
  const { expr } = fc.letrec<{ expr: MathExpr; operand: MathOperand }>((tie) => ({
    operand: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      literal,
      fieldOperand,
      tie("expr").map((e): MathOperand => ({ kind: "expr", expr: e as MathExpr })),
    ),
    expr: fc.oneof(
      fc
        .tuple(fc.constantFrom<MathExpr["op"]>("round", "floor", "ceil", "abs"), tie("operand"))
        .map(([op, a]): MathExpr => ({ op, operands: [a as MathOperand] })),
      fc
        .tuple(fc.constantFrom<MathExpr["op"]>("sub", "div", "mod"), tie("operand"), tie("operand"))
        .map(([op, a, b]): MathExpr => ({ op, operands: [a as MathOperand, b as MathOperand] })),
      fc
        .tuple(fc.constantFrom<MathExpr["op"]>("add", "mul", "min", "max"), fc.array(tie("operand"), { minLength: 1, maxLength: 3 }))
        .map(([op, list]): MathExpr => ({ op, operands: list as MathOperand[] })),
    ),
  }));
  return expr;
}

export function genTransformOp(params: ParamSpec[] = []): fc.Arbitrary<TransformOp> {
  const paths = fc.array(genFieldPath, { maxLength: 3 });
  return fc.oneof(
    paths.map((fields): TransformOp => ({ op: "pick", fields })),
    paths.map((fields): TransformOp => ({ op: "omit", fields })),
    fc.tuple(genFieldPath, fc.constantFrom("renamed", "user.alias", "s", "__proto__", "x.y.z")).map(
      ([from, to]): TransformOp => ({ op: "rename", from, to }),
    ),
    fc
      .tuple(
        fc.constantFrom("title", "s", "user.login", "__proto__"),
        fc.array(
          fc.oneof(
            genString.map((s) => s.replace(/\{|\}/g, "")),
            genFieldPath.map(refTo),
            fc.constantFrom(...PARAM_NAMES).map(refTo),
          ),
          { maxLength: 4 },
        ),
      )
      .map(([target, parts]): TransformOp => ({ op: "template", target, template: parts.join("") })),
    fc
      .tuple(fc.constantFrom("score", "n", "calc.v"), genMathExpr(params))
      .map(([target, expr]): TransformOp => ({ op: "math", target, expr })),
    genFieldPath.map((field): TransformOp => ({ op: "lowercase", field })),
    genFieldPath.map((field): TransformOp => ({ op: "uppercase", field })),
    fc
      .tuple(fc.constantFrom("first", "user.login", "c"), fc.array(genFieldPath, { maxLength: 3 }))
      .map(([target, sources]): TransformOp => ({ op: "coalesce", target, sources })),
    genFieldPath.map((field): TransformOp => ({ op: "parseNumber", field })),
  );
}

export function genSortConfig(params: ParamSpec[] = [], withLimit = true): fc.Arbitrary<{ field: string; direction: "asc" | "desc"; limit?: number }> {
  const numRef = genParamRef(params, ["number"]);
  const limit = withRef(fc.integer({ min: 0, max: 8 }), numRef);
  return fc
    .record({
      field: genFieldPath,
      direction: fc.constantFrom<"asc" | "desc">("asc", "desc"),
      limit: withLimit ? fc.option(limit, { nil: undefined }) : fc.constant(undefined),
    })
    .map(({ field, direction, limit: l }) => (l === undefined ? { field, direction } : { field, direction, limit: l as number }));
}

export const genAggregation: fc.Arbitrary<Aggregation> = fc
  .record({
    as: fc.constantFrom("count", "total", "mean", "lo", "hi", "head", "all", "stats.n"),
    kind: fc.constantFrom(...AGG_KINDS),
    field: genFieldPath,
  })
  .map(({ as, kind, field }) => (kind === "count" ? { as, kind } : { as, kind, field }));

export function genOutputConfig(params: ParamSpec[] = []): fc.Arbitrary<OutputNode["config"]> {
  const anyRef = genParamRef(params, ["string", "number", "boolean"]);
  const metaValue: fc.Arbitrary<Json> = anyRef ? fc.oneof(genConfigJson, anyRef) : genConfigJson;
  return fc
    .record({
      name: withRef(genLiteralString, genParamRef(params, ["string"])),
      shape: fc.constantFrom<"records" | "summary">("records", "summary"),
      metadata: fc.option(
        fc.array(fc.tuple(fc.constantFrom("source", "count", "name", "__proto__", "v"), metaValue), { maxLength: 3 }),
        { nil: undefined },
      ),
    })
    .map(({ name, shape, metadata }) => {
      const config: OutputNode["config"] = { name: name as string, shape };
      if (metadata) {
        const meta: { [key: string]: Json } = {};
        for (const [k, v] of metadata) defineKey(meta, k, v);
        config.metadata = meta;
      }
      return config;
    });
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/** Node and edge ids: short random strings plus lexicographic traps and prototype names. */
export const genId: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 1,
    arbitrary: fc.constantFrom("a", "A", "a1", "a10", "a2", "b", "Z", "_", "-", " ", "a b", "->", "__proto__", "constructor", "é", "10", "9"),
  },
  { weight: 3, arbitrary: fc.string({ minLength: 1, maxLength: 4 }) },
);

export const genGraphId: fc.Arbitrary<string> = fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,15}$/);

const genPosition = fc.option(
  fc.record({ x: fc.integer({ min: -2000, max: 2000 }), y: fc.double({ noNaN: true, noDefaultInfinity: true }) }),
  { nil: undefined },
);

// ---------------------------------------------------------------------------
// genDag: acyclic by construction (edges go forward in a random order)
// ---------------------------------------------------------------------------

export type DagCase = {
  graph: PipeGraph;
  /** A topological order of the node ids (the construction order). */
  topo: string[];
  /** Spare unique edge id for injected edges. */
  spareEdgeId: string;
};

/**
 * Random DAG of 1..9 `union` nodes (union accepts any number of inputs and has
 * an empty config). Parallel edges are allowed. Node ids are random, so the
 * construction order is unrelated to lexicographic order.
 */
export const genDag: fc.Arbitrary<DagCase> = fc.integer({ min: 1, max: 9 }).chain((n) =>
  fc
    .record({
      ids: fc.uniqueArray(genId, { minLength: n, maxLength: n }),
      pairs: fc.array(fc.tuple(fc.nat({ max: n - 1 }), fc.nat({ max: n - 1 })), { maxLength: n * 2 }),
      edgeIds: fc.uniqueArray(genId, { minLength: n * 2 + 1, maxLength: n * 2 + 1 }),
    })
    .map(({ ids, pairs, edgeIds }) => {
      const nodes: PipeNode[] = ids.map((id) => ({ id, kind: "union", config: {} }));
      const edges: PipeEdge[] = [];
      for (const [i, j] of pairs) {
        if (i === j) continue;
        const from = Math.min(i, j);
        const to = Math.max(i, j);
        edges.push({ id: edgeIds[edges.length] as string, source: ids[from] as string, target: ids[to] as string });
      }
      const graph: PipeGraph = { version: 1, id: "dag", name: "dag", description: "", nodes, edges };
      return { graph, topo: ids, spareEdgeId: edgeIds[edgeIds.length - 1] as string };
    }),
);

/** Arbitrary directed graph (cycles allowed, self-loops and parallel edges included), small enough for brute force. */
export const genDigraph: fc.Arbitrary<PipeGraph> = fc.integer({ min: 1, max: 7 }).chain((n) =>
  fc
    .record({
      ids: fc.uniqueArray(genId, { minLength: n, maxLength: n }),
      pairs: fc.array(fc.tuple(fc.nat({ max: n - 1 }), fc.nat({ max: n - 1 })), { maxLength: n * 2 }),
      edgeIds: fc.uniqueArray(genId, { minLength: n * 2, maxLength: n * 2 }),
    })
    .map(({ ids, pairs, edgeIds }) => ({
      version: 1 as const,
      id: "digraph",
      name: "digraph",
      description: "",
      nodes: ids.map((id): PipeNode => ({ id, kind: "union", config: {} })),
      edges: pairs.map(([i, j], k): PipeEdge => ({ id: edgeIds[k] as string, source: ids[i] as string, target: ids[j] as string })),
    })),
);

// ---------------------------------------------------------------------------
// genValidGraph: realistic, structurally valid pipes
// ---------------------------------------------------------------------------

type StepBlueprint =
  | { kind: "filter"; input: number; config: { combinator: "and" | "or"; predicates: Predicate[] } }
  | { kind: "transform"; input: number; config: { operations: TransformOp[] } }
  | { kind: "dedupe"; input: number; config: { field: string; keep: "first" | "last" } }
  | { kind: "sort"; input: number; config: { field: string; direction: "asc" | "desc"; limit?: number } }
  | { kind: "group"; input: number; config: { by: string; aggregations: Aggregation[] } }
  | { kind: "union"; inputs: number[] };

type Step = StepBlueprint & { wire: number | undefined; position: { x: number; y: number } | undefined };

function genStep(params: ParamSpec[]): fc.Arbitrary<Step> {
  const input = fc.nat();
  const blueprint: fc.Arbitrary<StepBlueprint> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("filter" as const), input, config: genFilterConfig(params) }) },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant("transform" as const),
        input,
        config: fc.record({ operations: fc.array(genTransformOp(params), { maxLength: 3 }) }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant("dedupe" as const),
        input,
        config: fc.record({ field: withRef(genFieldPath, null), keep: fc.constantFrom<"first" | "last">("first", "last") }),
      }),
    },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant("sort" as const), input, config: genSortConfig(params) }) },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant("group" as const),
        input,
        config: fc.record({ by: genFieldPath, aggregations: fc.array(genAggregation, { maxLength: 3 }) }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({ kind: fc.constant("union" as const), inputs: fc.array(fc.nat(), { minLength: 1, maxLength: 3 }) }),
    },
  );
  return fc
    .tuple(blueprint, params.length > 0 ? fc.option(fc.nat(), { nil: undefined, freq: 3 }) : fc.constant(undefined), genPosition)
    .map(([b, wire, position]) => ({ ...b, wire, position }) as Step);
}

export type ValidGraphOptions = { maxSteps?: number; maxSources?: number; maxRecords?: number };

/**
 * Structurally valid pipe: 1..3 sources and 0..3 params as roots, a random
 * sequence of operator steps where each step reads from any earlier record
 * node (fan-out and diamonds) or unions several, param edges wired into
 * operators, and exactly one output reading from any record node.
 */
export function genValidGraph(options: ValidGraphOptions = {}): fc.Arbitrary<PipeGraph> {
  const maxSteps = options.maxSteps ?? 7;
  const maxSources = options.maxSources ?? 3;
  const maxRecords = options.maxRecords ?? 10;
  return fc
    .tuple(genParamSpecs, fc.integer({ min: 1, max: maxSources }))
    .chain(([params, sourceCount]) =>
      fc.record({
        params: fc.constant(params),
        sources: fc.array(genRecords(maxRecords), { minLength: sourceCount, maxLength: sourceCount }),
        steps: fc.array(genStep(params), { maxLength: maxSteps }),
        outputInput: fc.nat(),
        outputConfig: genOutputConfig(params),
        nodeIds: fc.uniqueArray(genId, { minLength: 3 + 3 + maxSteps + 1, maxLength: 3 + 3 + maxSteps + 1 }),
        edgeIds: fc.uniqueArray(genId, { minLength: 4 * maxSteps + 4, maxLength: 4 * maxSteps + 4 }),
        graphId: genGraphId,
        name: genString,
        description: genString,
        positions: fc.array(genPosition, { minLength: 7, maxLength: 7 }),
      }),
    )
    .map((bp) => {
      const nodes: PipeNode[] = [];
      const edges: PipeEdge[] = [];
      let nextNode = 0;
      const takeNodeId = (): string => bp.nodeIds[nextNode++] as string;
      const addEdge = (source: string, target: string): void => {
        edges.push({ id: bp.edgeIds[edges.length] as string, source, target });
      };
      const place = <T extends PipeNode>(node: T, position: { x: number; y: number } | undefined): T => {
        if (position) node.position = position;
        return node;
      };

      const recordNodes: string[] = [];
      bp.sources.forEach((records, i) => {
        const id = takeNodeId();
        nodes.push(place({ id, kind: "source", config: { records } }, bp.positions[i]));
        recordNodes.push(id);
      });
      const paramIds: string[] = [];
      bp.params.forEach((config, i) => {
        const id = takeNodeId();
        nodes.push(place({ id, kind: "param", config }, bp.positions[3 + i]));
        paramIds.push(id);
      });

      for (const step of bp.steps) {
        const id = takeNodeId();
        const pick = (n: number): string => recordNodes[n % recordNodes.length] as string;
        if (step.kind === "union") {
          nodes.push(place({ id, kind: "union", config: {} }, step.position));
          for (const n of step.inputs) addEdge(pick(n), id);
        } else {
          nodes.push(place({ id, kind: step.kind, config: step.config } as PipeNode, step.position));
          addEdge(pick(step.input), id);
        }
        if (step.wire !== undefined && paramIds.length > 0) addEdge(paramIds[step.wire % paramIds.length] as string, id);
        recordNodes.push(id);
      }

      const outputId = takeNodeId();
      nodes.push(place({ id: outputId, kind: "output", config: bp.outputConfig }, bp.positions[6]));
      addEdge(recordNodes[bp.outputInput % recordNodes.length] as string, outputId);

      return { version: 1, id: bp.graphId, name: bp.name, description: bp.description, nodes, edges } satisfies PipeGraph;
    });
}

/** A valid graph paired with valid runtime params for its param nodes. */
export function genGraphWithParams(options: ValidGraphOptions = {}): fc.Arbitrary<{ graph: PipeGraph; params: RuntimeParams }> {
  return genValidGraph(options).chain((graph) => genParams(graph).map((params) => ({ graph, params })));
}

/** Deterministic permutation driven by generated keys (Fisher-Yates), so it shrinks well. */
export function permute<T>(items: readonly T[], keys: readonly number[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = (keys[i % Math.max(1, keys.length)] ?? 0) % (i + 1);
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

export const genPermutationKeys: fc.Arbitrary<number[]> = fc.array(fc.nat(), { minLength: 1, maxLength: 48 });
