// Yahoo! Pipes (2007-2015) JSON importer.
//
// Translates a `pipes.yahoo.com/pipes/pipe.info?_out=json` envelope or a bare
// `{ modules, wires, layout }` working graph into a PipeGraph v1. Pure and
// deterministic: no I/O, no clock, no code evaluation. Unsupported legacy
// modules are bypassed or omitted with a warning instead of failing the import.
import type {
  CanvasPosition,
  Combinator,
  Json,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Predicate,
  PredicateOp,
  Record as PipeRecord,
  SortNode,
  TransformOp,
  ValidationError,
} from "./types.js";
import { compareStrings, hashJson, isPlainObject } from "./json.js";
import { setFieldPath } from "./paths.js";
import { MAX_REGEX_LENGTH } from "./predicate.js";
import { GRAPH_ID_PATTERN, validateGraph } from "./validate.js";

export type YahooImportOptions = {
  /** Overrides the graph id (sanitized). Defaults to the envelope id. */
  id?: string;
  /** Overrides the graph name. Defaults to the envelope title. */
  name?: string;
  /** Overrides the graph description. Defaults to the envelope description. */
  description?: string;
  /**
   * Records for translated `fetch` / `fetchdata` / `feedautodiscovery` sources.
   * An array seeds every fetch module. An object is looked up by Yahoo module
   * id first, then by each of the module's URLs (concatenated in URL order).
   */
  seedRecords?: PipeRecord[] | { [urlOrModuleId: string]: PipeRecord[] };
};

export type YahooImportReport = {
  /** `pipe-info` for the `{ PIPE: { working } }` envelope, `working` for the bare graph. */
  format: "pipe-info" | "working" | null;
  /** Every fetch URL in module order, de-duplicated. */
  sourceUrls: string[];
  /** Human-readable notes about lossy or approximate translations. */
  warnings: string[];
  /** Yahoo module id -> HEXPIPES node id. Folded `truncate` modules map to the sort node that absorbed them. */
  nodeIdMap: { [yahooModuleId: string]: string };
  /** Yahoo module ids that were bypassed or omitted. */
  skippedModules: string[];
};

export type YahooImportErrorCode = "PARSE_ERROR" | "NOT_YAHOO_PIPE";

export type YahooImportResult =
  | { ok: true; graph: PipeGraph; validationErrors: ValidationError[]; report: YahooImportReport }
  | { ok: false; error: { code: YahooImportErrorCode; message: string }; report: YahooImportReport };

// ---------------------------------------------------------------------------
// Envelope detection
// ---------------------------------------------------------------------------

type YahooWorking = { modules: unknown[]; wires: unknown[]; layout?: unknown };
type YahooMeta = { id?: string; title?: string; description?: string };
type Unwrapped = { working: YahooWorking; format: "pipe-info" | "working"; meta: YahooMeta };

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function isWorking(value: unknown): value is YahooWorking {
  return isPlainObject(value) && Array.isArray(value.modules) && Array.isArray(value.wires);
}

function metaString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  return undefined;
}

/** Unwraps either format; `PARSE_ERROR` when `PIPE.working` is an unparseable string. */
function unwrapYahoo(value: unknown): Unwrapped | { error: { code: YahooImportErrorCode; message: string } } {
  const notPipe = {
    error: {
      code: "NOT_YAHOO_PIPE" as const,
      message: "Expected a Yahoo! Pipes export: { PIPE: { working } } or { modules, wires }",
    },
  };
  if (!isPlainObject(value)) return notPipe;
  if (isPlainObject(value.PIPE)) {
    const pipe = value.PIPE;
    let working: unknown = pipe.working;
    if (typeof working === "string") {
      const parsed = tryParseJson(working);
      if (!parsed.ok) return { error: { code: "PARSE_ERROR", message: "PIPE.working is not valid JSON: " + parsed.message } };
      working = parsed.value;
    }
    if (!isWorking(working)) return notPipe;
    const meta: YahooMeta = {};
    const id = metaString(value.id, pipe.id);
    const title = metaString(value.title, pipe.title, pipe.name);
    const description = metaString(value.description, pipe.description);
    if (id !== undefined) meta.id = id;
    if (title !== undefined) meta.title = title;
    if (description !== undefined) meta.description = description;
    return { working, format: "pipe-info", meta };
  }
  if (isWorking(value)) return { working: value, format: "working", meta: {} };
  return notPipe;
}

/**
 * True for a Yahoo! Pipes `pipe.info?_out=json` envelope (`PIPE.working` as a
 * JSON string or object) or a bare `{ modules, wires }` working graph. Strings
 * are parsed first.
 */
export function isYahooPipeJson(value: unknown): boolean {
  let candidate = value;
  if (typeof value === "string") {
    const parsed = tryParseJson(value);
    if (!parsed.ok) return false;
    candidate = parsed.value;
  }
  return !("error" in unwrapYahoo(candidate));
}

// ---------------------------------------------------------------------------
// Yahoo conf helpers
// ---------------------------------------------------------------------------

type YahooModule = { yid: string; type: string; conf: { [key: string]: unknown }; xy?: [number, number] };
/** A wire between two Yahoo modules; `terminal` is the target terminal name. */
type YahooLink = { source: string; target: string; terminal: string; order: number };

/** Yahoo conf entries look like `{ type, value }` or `{ type, terminal }`. */
function confEntry(entry: unknown): { value?: unknown; terminal?: string } {
  if (isPlainObject(entry)) {
    const out: { value?: unknown; terminal?: string } = {};
    if (Object.prototype.hasOwnProperty.call(entry, "value")) out.value = entry.value;
    if (typeof entry.terminal === "string" && entry.terminal !== "") out.terminal = entry.terminal;
    return out;
  }
  return entry === undefined ? {} : { value: entry };
}

function confText(entry: unknown): string | undefined {
  const { value } = confEntry(entry);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

/** Yahoo addressed item fields as `item.title`; HEXPIPES paths are relative to the record. */
function yahooField(path: string | undefined): string {
  const trimmed = (path ?? "").trim();
  return trimmed.startsWith("item.") ? trimmed.slice(5) : trimmed;
}

function scalarJson(value: unknown): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return "";
}

const NUMERIC_TEXT = /^\s*-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

/** Parses only finite numbers and non-blank numeric strings; never calls Number() on objects. */
function parseSafeFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && NUMERIC_TEXT.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const FILTER_OPS: { [yahooOp: string]: PredicateOp } = {
  contains: "contains",
  doesnotcontain: "not_contains",
  is: "eq",
  equals: "eq",
  isnot: "neq",
  matches: "regex",
  greater: "gt",
  greaterorequal: "gte",
  less: "lt",
  lessorequal: "lte",
};

const INVERTED_OPS: { [op: string]: PredicateOp } = {
  contains: "not_contains",
  not_contains: "contains",
  eq: "neq",
  neq: "eq",
  gt: "lte",
  gte: "lt",
  lt: "gte",
  lte: "gt",
};

const ORDERING_OPS: readonly string[] = ["gt", "gte", "lt", "lte"];

const PARAM_MODULES: { [type: string]: "string" | "number" } = {
  textinput: "string",
  urlinput: "string",
  numberinput: "number",
};

const FETCH_MODULES: readonly string[] = ["fetch", "fetchdata", "feedautodiscovery"];
const TRUNCATE_MODULES: readonly string[] = ["truncate", "tail"];
const SUPPORTED_MODULES: readonly string[] = [
  ...FETCH_MODULES,
  ...TRUNCATE_MODULES,
  ...Object.keys(PARAM_MODULES),
  "itembuilder",
  "filter",
  "uniq",
  "sort",
  "rename",
  "union",
  "output",
];

/** Field used when a standalone `truncate` becomes a sort node; absent fields keep input order. */
const TRUNCATE_ORDER_FIELD = "__yahoo_truncate_keep_order__";

function terminalRank(terminal: string): number {
  if (terminal === "_INPUT") return 0;
  if (terminal === "_OTHER") return 1;
  const match = /^_OTHER(\d+)$/.exec(terminal);
  return match ? 2 + Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function sanitizeGraphId(raw: string | undefined, fallbackSeed: unknown): string {
  if (raw !== undefined) {
    const cleaned = raw
      .trim()
      .replace(/[^A-Za-z0-9_.-]+/g, "-")
      .replace(/^[^A-Za-z0-9_]+/, "")
      .slice(0, 128)
      .replace(/-+$/, "");
    if (GRAPH_ID_PATTERN.test(cleaned)) return cleaned;
  }
  return "yahoo-pipe-" + hashJson(fallbackSeed).slice(-8);
}

function sanitizeNodeId(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function sanitizeParamName(raw: string | undefined, fallback: string): string {
  let name = (raw ?? "").trim().replace(/[^A-Za-z0-9_]+/g, "_");
  if (name === "") name = fallback;
  if (/^[0-9]/.test(name)) name = "_" + name;
  return name;
}

function cloneRecords(records: unknown, label: string, warnings: string[]): PipeRecord[] {
  const out: PipeRecord[] = [];
  asList(records).forEach((record, index) => {
    if (isPlainObject(record)) out.push(JSON.parse(JSON.stringify(record)) as PipeRecord);
    else warnings.push(label + ": seed record " + index + " is not a JSON object and was skipped");
  });
  return out;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

const COLUMN_GAP = 260;
const ROW_GAP = 140;
const MARGIN = 40;
const PARAM_ROW_Y = 40;
const FLOW_ROW_Y = 200;

/** Layers by longest record-edge path from the roots; nodes on cycles land after the rest. */
function computeLayers(nodes: PipeNode[], edges: PipeEdge[]): Map<string, number> {
  const ids = nodes.map((n) => n.id).sort(compareStrings);
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const edge of edges) {
    (next.get(edge.source) as string[]).push(edge.target);
    indegree.set(edge.target, (indegree.get(edge.target) as number) + 1);
  }
  const layer = new Map<string, number>();
  const ready = ids.filter((id) => indegree.get(id) === 0);
  while (ready.length > 0) {
    const id = ready.shift() as string;
    const depth = layer.get(id) ?? 0;
    layer.set(id, depth);
    for (const target of (next.get(id) as string[]).slice().sort(compareStrings)) {
      layer.set(target, Math.max(layer.get(target) ?? 0, depth + 1));
      const d = (indegree.get(target) as number) - 1;
      indegree.set(target, d);
      if (d === 0) ready.push(target);
    }
  }
  let max = 0;
  for (const value of layer.values()) max = Math.max(max, value);
  for (const id of ids) if (indegree.get(id) !== 0) layer.set(id, max + 1);
  return layer;
}

function layoutGraph(nodes: PipeNode[], edges: PipeEdge[], xyByNode: Map<string, [number, number]>): "preserved" | "layered" {
  const spots = nodes.map((n) => xyByNode.get(n.id));
  const complete = spots.every((xy) => xy !== undefined);
  let cramped = !complete;
  for (let i = 0; complete && !cramped && i < spots.length; i++) {
    for (let j = i + 1; j < spots.length; j++) {
      const a = spots[i] as [number, number];
      const b = spots[j] as [number, number];
      if (Math.abs(a[0] - b[0]) < 200 && Math.abs(a[1] - b[1]) < 110) {
        cramped = true;
        break;
      }
    }
  }
  if (!cramped) {
    const minX = Math.min(...spots.map((xy) => (xy as [number, number])[0]));
    const minY = Math.min(...spots.map((xy) => (xy as [number, number])[1]));
    const normalized = spots.map((xy) => {
      const [x, y] = xy as [number, number];
      return { x: Math.round(x - minX + MARGIN), y: Math.round(y - minY + MARGIN) };
    });
    if (normalized.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) {
      nodes.forEach((node, i) => {
        node.position = normalized[i] as CanvasPosition;
      });
      return "preserved";
    }
  }

  // Two rows: params along the top, the record flow left to right below them.
  const isParam = new Set(nodes.filter((n) => n.kind === "param").map((n) => n.id));
  const flowY = isParam.size > 0 ? FLOW_ROW_Y : MARGIN;
  const flowNodes = nodes.filter((n) => !isParam.has(n.id));
  const layers = computeLayers(flowNodes, edges.filter((e) => !isParam.has(e.source)));
  const positions = new Map<string, CanvasPosition>();
  const perColumn = new Map<number, number>();
  const byLayer = (a: PipeNode, b: PipeNode): number =>
    (layers.get(a.id) as number) - (layers.get(b.id) as number) || compareStrings(a.id, b.id);
  for (const node of flowNodes.slice().sort(byLayer)) {
    const column = layers.get(node.id) as number;
    const slot = perColumn.get(column) ?? 0;
    perColumn.set(column, slot + 1);
    positions.set(node.id, { x: MARGIN + column * COLUMN_GAP, y: flowY + slot * ROW_GAP });
  }
  const paramTargets = nodes
    .filter((n) => isParam.has(n.id))
    .map((n) => {
      const columns = edges.filter((e) => e.source === n.id && layers.has(e.target)).map((e) => layers.get(e.target) as number);
      return { id: n.id, column: columns.length > 0 ? Math.min(...columns) : 0 };
    })
    .sort((a, b) => a.column - b.column || compareStrings(a.id, b.id));
  let lastX = -Infinity;
  for (const { id, column } of paramTargets) {
    const x = Math.max(MARGIN + column * COLUMN_GAP, lastX + COLUMN_GAP);
    positions.set(id, { x, y: PARAM_ROW_Y });
    lastX = x;
  }
  for (const node of nodes) node.position = positions.get(node.id) as CanvasPosition;
  return "layered";
}

// ---------------------------------------------------------------------------
// Importer
// ---------------------------------------------------------------------------

/**
 * Resurrects a Yahoo! Pipes JSON export as a PipeGraph v1. Accepts JSON text
 * or an already-parsed value. Returns `ok: false` only when the input is not a
 * Yahoo! Pipes export; otherwise returns the graph with any remaining
 * `validateGraph` errors and a report of warnings and translations.
 */
export function importYahooPipe(input: string | unknown, options: YahooImportOptions = {}): YahooImportResult {
  const warnings: string[] = [];
  const report: YahooImportReport = { format: null, sourceUrls: [], warnings, nodeIdMap: {}, skippedModules: [] };

  let value: unknown = input;
  if (typeof input === "string") {
    const parsed = tryParseJson(input);
    if (!parsed.ok) return { ok: false, error: { code: "PARSE_ERROR", message: parsed.message }, report };
    value = parsed.value;
  }
  const unwrapped = unwrapYahoo(value);
  if ("error" in unwrapped) return { ok: false, error: unwrapped.error, report };
  const { working, meta } = unwrapped;
  report.format = unwrapped.format;

  const pipeName = options.name ?? meta.title ?? "Resurrected Yahoo! Pipe";
  const graphId = sanitizeGraphId(options.id ?? meta.id, working);
  const description = options.description ?? meta.description ?? "Resurrected from a Yahoo! Pipes JSON export.";

  // --- Layout coordinates by Yahoo module id.
  const xyByYid = new Map<string, [number, number]>();
  for (const entry of asList(working.layout)) {
    if (!isPlainObject(entry) || typeof entry.id !== "string" || !Array.isArray(entry.xy)) continue;
    const [x, y] = entry.xy as unknown[];
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
      xyByYid.set(entry.id, [x, y]);
    }
  }

  // --- Modules.
  const modules: YahooModule[] = [];
  const moduleByYid = new Map<string, YahooModule>();
  working.modules.forEach((entry, index) => {
    if (!isPlainObject(entry) || typeof entry.id !== "string" || entry.id === "") {
      warnings.push("modules[" + index + "] has no string id and was skipped");
      return;
    }
    if (moduleByYid.has(entry.id)) {
      warnings.push("Module id \"" + entry.id + "\" appears more than once; later copies were skipped");
      return;
    }
    const rawType = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
    const type = entry.id === "_OUTPUT" ? "output" : rawType;
    const module: YahooModule = { yid: entry.id, type, conf: isPlainObject(entry.conf) ? entry.conf : {} };
    const xy = xyByYid.get(entry.id);
    if (xy) module.xy = xy;
    modules.push(module);
    moduleByYid.set(entry.id, module);
  });

  // --- Wires.
  const links: YahooLink[] = [];
  working.wires.forEach((entry, index) => {
    const src = isPlainObject(entry) && isPlainObject(entry.src) ? entry.src : null;
    const tgt = isPlainObject(entry) && isPlainObject(entry.tgt) ? entry.tgt : null;
    const source = src && typeof src.moduleid === "string" ? src.moduleid : undefined;
    const target = tgt && typeof tgt.moduleid === "string" ? tgt.moduleid : undefined;
    if (source === undefined || target === undefined || !moduleByYid.has(source) || !moduleByYid.has(target)) {
      warnings.push("wires[" + index + "] does not connect two known modules and was dropped");
      return;
    }
    const terminal = tgt && typeof tgt.id === "string" && tgt.id !== "" ? tgt.id : "_INPUT";
    links.push({ source, target, terminal, order: index });
  });

  const typeOf = (yid: string): string => (moduleByYid.get(yid) as YahooModule).type;
  const isParamModule = (yid: string): boolean => Object.prototype.hasOwnProperty.call(PARAM_MODULES, typeOf(yid));

  // --- Node ids (Map avoids Object.prototype collisions on ids like "constructor" or "__proto__").
  const usedIds = new Set<string>();
  const nodeIdLookup = new Map<string, string>();
  const setNodeIdMap = (yid: string, id: string): void => {
    nodeIdLookup.set(yid, id);
    Object.defineProperty(report.nodeIdMap, yid, { value: id, enumerable: true, writable: true, configurable: true });
  };
  const nodeIdFor = (module: YahooModule): string => {
    const existing = nodeIdLookup.get(module.yid);
    if (existing !== undefined) return existing;
    const base = sanitizeNodeId(module.yid, module.type || "module");
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = base + "-" + n;
    usedIds.add(id);
    setNodeIdMap(module.yid, id);
    return id;
  };

  const nodes = new Map<string, PipeNode>(); // keyed by Yahoo module id

  // --- Params first, so terminal bindings can resolve names.
  const paramNameByYid = new Map<string, string>();
  const usedParamNames = new Set<string>();
  for (const module of modules) {
    const paramType = PARAM_MODULES[module.type];
    if (paramType === undefined || !Object.prototype.hasOwnProperty.call(PARAM_MODULES, module.type)) continue;
    const rawName = confText(module.conf.name);
    let name = sanitizeParamName(rawName, "param_" + (paramNameByYid.size + 1));
    const base = name;
    for (let n = 2; usedParamNames.has(name); n++) name = base + "_" + n;
    if (rawName !== name) {
      warnings.push(module.type + " \"" + module.yid + "\": parameter name " + JSON.stringify(rawName ?? null) + " became \"" + name + "\"");
    }
    usedParamNames.add(name);
    paramNameByYid.set(module.yid, name);
    let defaultValue: string | number;
    if (paramType === "number") {
      const parsed = parseSafeFiniteNumber(confEntry(module.conf.default).value);
      defaultValue = parsed !== undefined ? parsed || 0 : 0;
    } else {
      defaultValue = confText(module.conf.default) ?? "";
    }
    nodes.set(module.yid, {
      id: nodeIdFor(module),
      kind: "param",
      config: {
        name,
        type: paramType,
        default: defaultValue,
        description: confText(module.conf.prompt) ?? rawName ?? name,
      },
    });
  }

  // Terminal bindings: "<target yid>\u0000<terminal>" -> param name.
  const bindings = new Map<string, string>();
  let paramLinks: YahooLink[] = [];
  let recordLinks: YahooLink[] = [];
  for (const link of links) {
    if (isParamModule(link.source)) {
      bindings.set(link.target + "\u0000" + link.terminal, paramNameByYid.get(link.source) as string);
      paramLinks.push(link);
    } else {
      recordLinks.push(link);
    }
  }
  const consumedBindings = new Set<string>();
  const boundParam = (yid: string, entry: unknown): string | undefined => {
    const { terminal } = confEntry(entry);
    if (terminal === undefined) return undefined;
    const key = yid + "\u0000" + terminal;
    const name = bindings.get(key);
    if (name !== undefined) consumedBindings.add(key);
    return name;
  };

  // --- Bypass or omit unsupported legacy modules.
  for (const module of modules) {
    if (SUPPORTED_MODULES.includes(module.type)) continue;
    const label = (module.type || "untyped") + " module \"" + module.yid + "\"";
    const ins = recordLinks.filter((l) => l.target === module.yid);
    const outs = recordLinks.filter((l) => l.source === module.yid);
    recordLinks = recordLinks.filter((l) => l.target !== module.yid && l.source !== module.yid);
    paramLinks = paramLinks.filter((l) => l.target !== module.yid);
    report.skippedModules.push(module.yid);
    if (ins.length === 1) {
      const upstream = ins[0] as YahooLink;
      for (const out of outs) recordLinks.push({ source: upstream.source, target: out.target, terminal: out.terminal, order: out.order });
      warnings.push("Unsupported " + label + " was bypassed: its input now flows straight to its downstream modules");
    } else {
      warnings.push(
        "Unsupported " + label + " was omitted (" + ins.length + " inputs" +
          (outs.length > 0 ? ", " + outs.length + " downstream input(s) left unconnected" : "") + ")",
      );
    }
  }

  // --- Translate supported modules.
  for (const module of modules) {
    const { yid, type, conf } = module;
    if (nodes.has(yid) || !SUPPORTED_MODULES.includes(type) || TRUNCATE_MODULES.includes(type)) continue;
    const id = (): string => nodeIdFor(module);
    const label = type + " \"" + yid + "\"";

    if (FETCH_MODULES.includes(type)) {
      const urls = asList(conf.URL)
        .map((entry) => confText(entry))
        .filter((url): url is string => url !== undefined && url.trim() !== "")
        .map((url) => url.trim());
      for (const url of urls) if (!report.sourceUrls.includes(url)) report.sourceUrls.push(url);
      if (type === "fetchdata" && confText(conf.path)) {
        warnings.push(label + ": item path \"" + confText(conf.path) + "\" is not applied; seed the records found at that path");
      }
      const seeds = options.seedRecords;
      let records: PipeRecord[] = [];
      if (Array.isArray(seeds)) {
        records = cloneRecords(seeds, label, warnings);
      } else if (isPlainObject(seeds)) {
        if (Object.prototype.hasOwnProperty.call(seeds, yid)) records = cloneRecords(seeds[yid], label, warnings);
        else for (const url of urls) if (Object.prototype.hasOwnProperty.call(seeds, url)) records.push(...cloneRecords(seeds[url], label, warnings));
      }
      if (seeds === undefined) {
        warnings.push(label + ": no seed records supplied; the source emits [] until you import or fetch data");
      }
      nodes.set(yid, { id: id(), kind: "source", config: { records } });
      continue;
    }

    switch (type) {
      case "itembuilder": {
        let record: PipeRecord = {};
        asList(conf.attrs).forEach((attr, index) => {
          const key = isPlainObject(attr) ? confText(attr.key)?.trim() : undefined;
          if (!key) {
            warnings.push(label + ": attrs[" + index + "] has no key and was skipped");
            return;
          }
          const entry = isPlainObject(attr) ? attr.value : undefined;
          if (boundParam(yid, entry) !== undefined) {
            warnings.push(label + ": attribute \"" + key + "\" is wired to a parameter; source records are static data, so the literal value is used");
          }
          record = setFieldPath(record, key, scalarJson(confEntry(entry).value ?? ""));
        });
        nodes.set(yid, { id: id(), kind: "source", config: { records: [record] } });
        break;
      }
      case "filter": {
        const combine: Combinator = (confText(conf.COMBINE) ?? "and").toLowerCase() === "or" ? "or" : "and";
        const block = (confText(conf.MODE) ?? "permit").toLowerCase() === "block";
        const predicates: Predicate[] = [];
        asList(conf.RULE).forEach((rule, index) => {
          const at = label + " RULE[" + index + "]";
          if (!isPlainObject(rule)) {
            warnings.push(at + " is not an object and was skipped");
            return;
          }
          const yahooOp = (confText(rule.op) ?? "").toLowerCase();
          let op = FILTER_OPS[yahooOp];
          if (op === undefined || !Object.prototype.hasOwnProperty.call(FILTER_OPS, yahooOp)) {
            warnings.push(at + ": operator \"" + yahooOp + "\" has no HEXPIPES equivalent; the rule was skipped");
            return;
          }
          const fieldParam = boundParam(yid, rule.field);
          const field = fieldParam !== undefined ? "{{" + fieldParam + "}}" : yahooField(confText(rule.field));
          const param = boundParam(yid, rule.value);
          let value: Json;
          if (param !== undefined) {
            value = "{{" + param + "}}";
          } else {
            const literal = confEntry(rule.value).value;
            if (confEntry(rule.value).terminal !== undefined && literal === undefined) {
              warnings.push(at + ": value terminal \"" + confEntry(rule.value).terminal + "\" has no parameter wired in; using \"\"");
            }
            value = scalarJson(literal ?? "");
            if (ORDERING_OPS.includes(op) && typeof value === "string" && NUMERIC_TEXT.test(value)) value = Number(value);
            if (op === "regex" && typeof value !== "string") value = value === null ? "" : String(value);
          }
          if (block) {
            if (op === "regex") {
              const inverted = "^(?![\\s\\S]*(?:" + String(value) + "))";
              if (inverted.length > MAX_REGEX_LENGTH) {
                warnings.push(at + ": \"matches\" cannot be inverted for block mode within the " + MAX_REGEX_LENGTH + "-character regex limit; the rule was skipped");
                return;
              }
              warnings.push(
                at + ": \"matches\" has no direct inverse, so block mode uses the negative lookahead " +
                  JSON.stringify(inverted) + "; records missing \"" + field + "\" are now dropped instead of kept",
              );
              value = inverted;
            } else {
              const original = op;
              op = INVERTED_OPS[op] as PredicateOp;
              if (ORDERING_OPS.includes(original)) {
                warnings.push(at + ": block mode inverts \"" + yahooOp + "\" to " + op + "; records whose \"" + field + "\" is missing or not comparable are now dropped");
              }
            }
          }
          predicates.push({ field, op, value });
        });
        if (predicates.length === 0) warnings.push(label + " has no translatable rules; it passes every record");
        // De Morgan: block keeps records for which NOT(r1 combine r2 ...) holds.
        const combinator: Combinator = block ? (combine === "and" ? "or" : "and") : combine;
        nodes.set(yid, { id: id(), kind: "filter", config: { combinator, predicates } });
        break;
      }
      case "uniq":
        nodes.set(yid, { id: id(), kind: "dedupe", config: { field: yahooField(confText(conf.field)), keep: "first" } });
        break;
      case "sort": {
        const keys = asList(conf.KEY);
        const first = isPlainObject(keys[0]) ? keys[0] : {};
        if (keys.length > 1) warnings.push(label + ": only the first of " + keys.length + " sort keys is used");
        const fieldParam = boundParam(yid, first.field);
        const field = fieldParam !== undefined ? "{{" + fieldParam + "}}" : yahooField(confText(first.field));
        const direction = (confText(first.dir) ?? "ASC").toUpperCase() === "DESC" ? "desc" : "asc";
        nodes.set(yid, { id: id(), kind: "sort", config: { field, direction } });
        break;
      }
      case "rename": {
        const operations: TransformOp[] = [];
        asList(conf.RULE).forEach((rule, index) => {
          if (!isPlainObject(rule)) return;
          const from = yahooField(confText(rule.field));
          const to = yahooField(confText(rule.newval));
          const mode = (confText(rule.op) ?? "rename").toLowerCase();
          if (mode === "rename") operations.push({ op: "rename", from, to });
          else if (mode === "copy") operations.push({ op: "coalesce", target: to, sources: [from] });
          else warnings.push(label + " RULE[" + index + "]: operation \"" + mode + "\" is not supported and was skipped");
        });
        nodes.set(yid, { id: id(), kind: "transform", config: { operations } });
        break;
      }
      case "union":
        nodes.set(yid, { id: id(), kind: "union", config: {} });
        break;
      case "output":
        nodes.set(yid, { id: id(), kind: "output", config: { name: pipeName, shape: "summary" } });
        break;
    }
  }

  // --- truncate / tail: fold into an upstream sort, or become a sort with limit.
  for (const module of modules) {
    if (!TRUNCATE_MODULES.includes(module.type)) continue;
    const label = module.type + " \"" + module.yid + "\"";
    const param = boundParam(module.yid, module.conf.count);
    let limit: number | string | undefined;
    if (param !== undefined) {
      limit = "{{" + param + "}}";
    } else {
      const parsed = parseSafeFiniteNumber(confEntry(module.conf.count).value);
      if (parsed !== undefined && Number.isInteger(parsed) && parsed >= 0) limit = parsed;
      else warnings.push(label + ": count " + JSON.stringify(confText(module.conf.count) ?? null) + " is not a non-negative integer; no limit applied");
    }
    const isTail = module.type === "tail";
    const ins = recordLinks.filter((l) => l.target === module.yid);
    const upstream = ins.length === 1 ? nodes.get((ins[0] as YahooLink).source) : undefined;
    const upstreamYid = ins.length === 1 ? (ins[0] as YahooLink).source : "";
    const foldable =
      upstream !== undefined &&
      upstream.kind === "sort" &&
      upstream.config.limit === undefined &&
      upstream.config.slice === undefined &&
      recordLinks.filter((l) => l.source === upstreamYid).length === 1;
    if (foldable && upstream.kind === "sort") {
      if (limit !== undefined) {
        (upstream.config as SortNode["config"]).limit = limit as unknown as number;
        if (isTail) (upstream.config as SortNode["config"]).slice = "tail";
      }
      recordLinks = recordLinks
        .filter((l) => l.target !== module.yid)
        .map((l) => (l.source === module.yid ? { ...l, source: upstreamYid } : l));
      paramLinks = paramLinks.map((l) => (l.target === module.yid ? { ...l, target: upstreamYid, terminal: l.target + "\u0000" + l.terminal } : l));
      setNodeIdMap(module.yid, upstream.id);
      continue;
    }
    const config: SortNode["config"] = { field: TRUNCATE_ORDER_FIELD, direction: "asc" };
    if (limit !== undefined) {
      config.limit = limit as unknown as number;
      if (isTail) config.slice = "tail";
    }
    nodes.set(module.yid, { id: nodeIdFor(module), kind: "sort", config });
    warnings.push(
      label +
        " has no upstream sort to fold into; it became a sort node on \"" +
        TRUNCATE_ORDER_FIELD +
        "\", keeping incoming order" +
        (isTail ? " and taking the last items" : ""),
    );
  }

  // --- Output metadata (sourceUrls is complete now).
  for (const node of nodes.values()) {
    if (node.kind === "output") node.config.metadata = { resurrectedFrom: "yahoo-pipes", sourceUrls: report.sourceUrls.slice() };
  }

  // --- Edges.
  type DraftEdge = { source: string; target: string; terminal: string; order: number };
  const drafts: DraftEdge[] = [];
  for (const link of recordLinks) {
    const source = nodes.get(link.source);
    const target = nodes.get(link.target);
    if (source && target) drafts.push({ source: source.id, target: target.id, terminal: link.terminal, order: link.order });
  }
  const seenParamEdges = new Set<string>();
  for (const link of paramLinks) {
    const source = nodes.get(link.source);
    const target = nodes.get(link.target);
    if (!source || !target) continue;
    if (target.kind === "source" || target.kind === "param") {
      warnings.push(
        "Parameter \"" + paramNameByYid.get(link.source) + "\" was wired into " + typeOf(link.target) + " \"" + link.target +
          "\"; HEXPIPES " + target.kind + " nodes take no inputs, so the wire was dropped",
      );
      continue;
    }
    const bindingKey = link.terminal.includes("\u0000") ? link.terminal : link.target + "\u0000" + link.terminal;
    if (!consumedBindings.has(bindingKey)) {
      warnings.push(
        "Parameter \"" + paramNameByYid.get(link.source) + "\" wired into terminal \"" + link.terminal + "\" of " + typeOf(link.target) + " \"" + link.target +
          "\" is not supported and was dropped",
      );
      continue;
    }
    const key = source.id + "\u0000" + target.id;
    if (seenParamEdges.has(key)) continue;
    seenParamEdges.add(key);
    drafts.push({ source: source.id, target: target.id, terminal: link.terminal, order: link.order });
  }
  // Union inputs follow Yahoo terminal order (_INPUT, _OTHER, _OTHER1, ...) via zero-padded ids.
  drafts.sort(
    (a, b) =>
      compareStrings(a.target, b.target) ||
      terminalRank(a.terminal) - terminalRank(b.terminal) ||
      compareStrings(a.terminal, b.terminal) ||
      a.order - b.order ||
      compareStrings(a.source, b.source),
  );
  const width = Math.max(2, String(drafts.length).length);
  const edges: PipeEdge[] = drafts.map((d, i) => ({ id: "e" + String(i + 1).padStart(width, "0"), source: d.source, target: d.target }));

  // --- Nodes in Yahoo module order, then layout.
  const nodeList: PipeNode[] = [];
  const xyByNode = new Map<string, [number, number]>();
  for (const module of modules) {
    const node = nodes.get(module.yid);
    if (!node) continue;
    nodeList.push(node);
    if (module.xy) xyByNode.set(node.id, module.xy);
  }
  layoutGraph(nodeList, edges, xyByNode);

  const graph: PipeGraph = { version: 1, id: graphId, name: pipeName, description, nodes: nodeList, edges };
  return { ok: true, graph, validationErrors: validateGraph(graph), report };
}

// ---------------------------------------------------------------------------
// Sample: a classic 2008 tech feed aggregator (MIT-licensed, written for HEXPIPES)
// ---------------------------------------------------------------------------

const CLASSIC_2008_WORKING = {
  modules: [
    {
      type: "fetch",
      id: "sw-101",
      conf: {
        URL: [
          { type: "url", value: "http://news.ycombinator.com/rss" },
          { type: "url", value: "http://www.reddit.com/r/programming/.rss" },
        ],
      },
    },
    {
      type: "textinput",
      id: "sw-102",
      conf: {
        name: { type: "text", value: "excludeKeyword" },
        prompt: { type: "text", value: "Drop stories whose title contains" },
        position: { type: "number", value: "" },
        default: { type: "text", value: "hiring" },
        debug: { type: "text", value: "hiring" },
      },
    },
    {
      type: "numberinput",
      id: "sw-103",
      conf: {
        name: { type: "text", value: "minPoints" },
        prompt: { type: "text", value: "Minimum points" },
        position: { type: "number", value: "" },
        default: { type: "number", value: "100" },
        debug: { type: "number", value: "100" },
      },
    },
    {
      type: "filter",
      id: "sw-104",
      conf: {
        MODE: { type: "text", value: "permit" },
        COMBINE: { type: "text", value: "and" },
        RULE: [
          {
            field: { type: "text", value: "item.title" },
            op: { type: "text", value: "doesnotcontain" },
            value: { type: "text", terminal: "RULE_1_value" },
          },
          {
            field: { type: "text", value: "item.points" },
            op: { type: "text", value: "greaterorequal" },
            value: { type: "number", terminal: "RULE_2_value" },
          },
        ],
      },
    },
    { type: "uniq", id: "sw-105", conf: { field: { type: "text", value: "item.url" } } },
    {
      type: "sort",
      id: "sw-106",
      conf: { KEY: [{ field: { type: "text", value: "item.points" }, dir: { type: "text", value: "DESC" } }] },
    },
    { type: "truncate", id: "sw-107", conf: { count: { type: "number", value: "10" } } },
    { type: "output", id: "_OUTPUT", conf: {} },
  ],
  terminaldata: [],
  layout: [
    { id: "sw-101", xy: [30, 20] },
    { id: "sw-102", xy: [320, 20] },
    { id: "sw-103", xy: [320, 90] },
    { id: "sw-104", xy: [40, 160] },
    { id: "sw-105", xy: [40, 300] },
    { id: "sw-106", xy: [40, 370] },
    { id: "sw-107", xy: [40, 440] },
    { id: "_OUTPUT", xy: [60, 520] },
  ],
  wires: [
    { id: "_w1", src: { id: "_OUTPUT", moduleid: "sw-101" }, tgt: { id: "_INPUT", moduleid: "sw-104" } },
    { id: "_w2", src: { id: "_OUTPUT", moduleid: "sw-102" }, tgt: { id: "RULE_1_value", moduleid: "sw-104" } },
    { id: "_w3", src: { id: "_OUTPUT", moduleid: "sw-103" }, tgt: { id: "RULE_2_value", moduleid: "sw-104" } },
    { id: "_w4", src: { id: "_OUTPUT", moduleid: "sw-104" }, tgt: { id: "_INPUT", moduleid: "sw-105" } },
    { id: "_w5", src: { id: "_OUTPUT", moduleid: "sw-105" }, tgt: { id: "_INPUT", moduleid: "sw-106" } },
    { id: "_w6", src: { id: "_OUTPUT", moduleid: "sw-106" }, tgt: { id: "_INPUT", moduleid: "sw-107" } },
    { id: "_w7", src: { id: "_OUTPUT", moduleid: "sw-107" }, tgt: { id: "_INPUT", moduleid: "_OUTPUT" } },
  ],
};

/**
 * A `pipe.info?_out=json` envelope for a classic 2008 Tech Feed Aggregator:
 * fetch -> filter (permit/and; title does not contain {{excludeKeyword}},
 * points >= {{minPoints}}, both wired through terminals) -> uniq(url) ->
 * sort(points DESC) -> truncate(10) -> _OUTPUT. `PIPE.working` is a JSON
 * string, as the original service returned it. Original sample, MIT license.
 */
export const CLASSIC_2008_YAHOO_PIPE_JSON: string = JSON.stringify(
  {
    PIPE: { working: JSON.stringify(CLASSIC_2008_WORKING) },
    id: "TechFeedAggregator2008",
    title: "2008 Tech Feed Aggregator",
    description: "Merges tech news feeds, drops stories mentioning a keyword, keeps well-voted stories, and returns the top 10 by points.",
  },
  null,
  2,
);
