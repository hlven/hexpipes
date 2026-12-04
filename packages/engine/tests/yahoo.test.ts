import { describe, expect, it } from "vitest";
import {
  CLASSIC_2008_YAHOO_PIPE_JSON,
  compareOutputs,
  compileStandaloneMcpServer,
  deriveInputSchema,
  executePipe,
  extractMcpSessionModule,
  importYahooPipe,
  isYahooPipeJson,
  validateGraph,
} from "../src/index.js";
import type { Json, JsonSchemaObject, PipeGraph, PipeNode, Record, YahooImportResult } from "../src/index.js";

type SessionModule = {
  GRAPH: PipeGraph;
  TOOL_NAME: string;
  INPUT_SCHEMA: JsonSchemaObject;
  handleMcpMessage: (message: unknown) => { [key: string]: Json } | null;
  resetMcpSession: () => void;
};

async function importSource<T>(source: string): Promise<T> {
  return (await import("data:text/javascript;base64," + Buffer.from(source, "utf8").toString("base64"))) as T;
}

type Ok = Extract<YahooImportResult, { ok: true }>;

function imported(input: unknown, options?: Parameters<typeof importYahooPipe>[1]): Ok {
  const result = importYahooPipe(input, options);
  if (!result.ok) throw new Error("import failed: " + result.error.message);
  return result;
}

function nodeOf(result: Ok, yahooId: string): PipeNode {
  const id = result.report.nodeIdMap[yahooId];
  const node = result.graph.nodes.find((n) => n.id === id);
  if (!node) throw new Error("no node for " + yahooId);
  return node;
}

const conf = (value: Json) => ({ type: "text", value });
const wire = (id: string, src: string, tgt: string, terminal = "_INPUT") => ({
  id,
  src: { id: "_OUTPUT", moduleid: src },
  tgt: { id: terminal, moduleid: tgt },
});
const fetchModule = (id = "sw-1", url = "http://example.com/feed.rss") => ({ type: "fetch", id, conf: { URL: conf(url) } });
const outputModule = { type: "output", id: "_OUTPUT", conf: {} };

/** fetch -> <middle> -> _OUTPUT */
function chain(middle: { type: string; id: string; conf: unknown }[], extraModules: unknown[] = [], extraWires: unknown[] = []) {
  const ids = ["sw-1", ...middle.map((m) => m.id), "_OUTPUT"];
  const wires = ids.slice(1).map((id, i) => wire("_w" + (i + 1), ids[i] as string, id));
  return { modules: [fetchModule(), ...middle, ...extraModules, outputModule], wires: [...wires, ...extraWires] };
}

const STORIES: Record[] = [
  { title: "Show HN: A tiny Lisp", url: "http://a.example/lisp", points: 340 },
  { title: "We are hiring Rails devs", url: "http://b.example/jobs", points: 500 },
  { title: "Why Git beats SVN", url: "http://c.example/git", points: 220 },
  { title: "Why Git beats SVN (repost)", url: "http://c.example/git", points: 90 },
  { title: "iPhone SDK first look", url: "http://d.example/sdk", points: 410 },
  { title: "Low effort post", url: "http://e.example/low", points: 12 },
  { title: "Erlang in production", url: "http://f.example/erlang", points: 150 },
  { title: "Startup hiring advice", url: "http://g.example/advice", points: 260 },
  { title: "Python 3000 released", url: "http://h.example/py3k", points: 610 },
  { title: "Chrome ships", url: "http://i.example/chrome", points: 700 },
  { title: "Android G1 review", url: "http://j.example/g1", points: 180 },
  { title: "Haskell monads, again", url: "http://k.example/monads", points: 130 },
  { title: "AWS EC2 leaves beta", url: "http://l.example/ec2", points: 320 },
  { title: "GitHub launches", url: "http://m.example/github", points: 450 },
  { title: "Dropbox demo video", url: "http://n.example/dropbox", points: 290 },
];

describe("isYahooPipeJson", () => {
  it("detects the pipe.info envelope with a stringified or object working graph", () => {
    expect(isYahooPipeJson(CLASSIC_2008_YAHOO_PIPE_JSON)).toBe(true);
    expect(isYahooPipeJson(JSON.parse(CLASSIC_2008_YAHOO_PIPE_JSON))).toBe(true);
    expect(isYahooPipeJson({ PIPE: { working: { modules: [], wires: [] } } })).toBe(true);
  });

  it("detects the bare working graph and rejects everything else", () => {
    expect(isYahooPipeJson({ modules: [], wires: [], layout: [] })).toBe(true);
    expect(isYahooPipeJson({ version: 1, nodes: [], edges: [] })).toBe(false);
    expect(isYahooPipeJson({ PIPE: { working: "{not json" } })).toBe(false);
    expect(isYahooPipeJson({ modules: [] })).toBe(false);
    expect(isYahooPipeJson("not json")).toBe(false);
    expect(isYahooPipeJson(null)).toBe(false);
    expect(isYahooPipeJson([])).toBe(false);
  });
});

describe("importYahooPipe: envelopes and errors", () => {
  const working = chain([{ type: "uniq", id: "sw-2", conf: { field: conf("item.url") } }]);

  it("imports the PIPE.working stringified envelope with metadata", () => {
    const text = JSON.stringify({ PIPE: { working: JSON.stringify(working) }, id: "abc123", title: "My pipe", description: "Desc" });
    const result = imported(text);
    expect(result.report.format).toBe("pipe-info");
    expect(result.graph).toMatchObject({ version: 1, id: "abc123", name: "My pipe", description: "Desc" });
    expect(result.validationErrors).toEqual([]);
  });

  it("imports the bare { modules, wires, layout } format with the same nodes", () => {
    const bare = imported(working);
    const enveloped = imported({ PIPE: { working } });
    expect(bare.report.format).toBe("working");
    expect(bare.graph.nodes).toEqual(enveloped.graph.nodes);
    expect(bare.graph.edges).toEqual(enveloped.graph.edges);
    expect(bare.graph.id).toMatch(/^yahoo-pipe-[0-9a-f]{8}$/);
    expect(bare.graph.name).toBe("Resurrected Yahoo! Pipe");
  });

  it("returns PARSE_ERROR and NOT_YAHOO_PIPE without throwing", () => {
    expect(importYahooPipe("{oops")).toMatchObject({ ok: false, error: { code: "PARSE_ERROR" } });
    expect(importYahooPipe({ PIPE: { working: "{oops" } })).toMatchObject({ ok: false, error: { code: "PARSE_ERROR" } });
    expect(importYahooPipe({ nodes: [] })).toMatchObject({ ok: false, error: { code: "NOT_YAHOO_PIPE" } });
  });

  it("sanitizes graph, node, and edge ids and is deterministic", () => {
    const messy = {
      PIPE: { working: { modules: [{ type: "fetch", id: "sw 1#", conf: {} }, { type: "output", id: "_OUTPUT", conf: {} }], wires: [wire("w", "sw 1#", "_OUTPUT")] } },
      id: "--my pipe/2008!!",
    };
    const result = imported(messy);
    expect(result.graph.id).toBe("my-pipe-2008");
    expect(result.graph.nodes.map((n) => n.id)).toEqual(["sw-1", "_OUTPUT"]);
    expect(result.graph.edges).toEqual([{ id: "e01", source: "sw-1", target: "_OUTPUT" }]);
    expect(result.validationErrors).toEqual([]);
    expect(importYahooPipe(messy)).toEqual(result);
    expect(imported(messy, { id: "%%%" }).graph.id).toMatch(/^yahoo-pipe-/);
  });
});

describe("importYahooPipe: module translations", () => {
  it("maps fetch to a seeded source and records URLs", () => {
    const working = {
      modules: [
        { type: "fetch", id: "sw-1", conf: { URL: [conf("http://a.example/rss"), conf("http://b.example/rss")] } },
        { type: "fetchdata", id: "sw-2", conf: { URL: conf("http://c.example/api.json"), path: conf("items") } },
        { type: "union", id: "sw-3", conf: {} },
        outputModule,
      ],
      wires: [wire("_w1", "sw-1", "sw-3"), wire("_w2", "sw-2", "sw-3", "_OTHER"), wire("_w3", "sw-3", "_OUTPUT")],
    };
    const byUrl = imported(working, { seedRecords: { "http://b.example/rss": [{ n: 1 }], "sw-2": [{ n: 2 }] } });
    expect(byUrl.report.sourceUrls).toEqual(["http://a.example/rss", "http://b.example/rss", "http://c.example/api.json"]);
    expect(nodeOf(byUrl, "sw-1").config).toEqual({ records: [{ n: 1 }] });
    expect(nodeOf(byUrl, "sw-2").config).toEqual({ records: [{ n: 2 }] });
    expect(byUrl.report.warnings.some((w) => w.includes("item path \"items\""))).toBe(true);

    const empty = imported(working);
    expect(nodeOf(empty, "sw-1").config).toEqual({ records: [] });
    expect(empty.validationErrors).toEqual([]);
    expect(executePipe(empty.graph).errors).toEqual([]);
  });

  it("maps itembuilder to a one-record source", () => {
    const result = imported({
      modules: [
        { type: "itembuilder", id: "sw-1", conf: { attrs: [{ key: conf("title"), value: conf("Hello 2008") }, { key: conf("meta.score"), value: { type: "number", value: 7 } }] } },
        outputModule,
      ],
      wires: [wire("_w1", "sw-1", "_OUTPUT")],
    });
    expect(nodeOf(result, "sw-1")).toMatchObject({ kind: "source", config: { records: [{ title: "Hello 2008", meta: { score: 7 } }] } });
    expect(executePipe(result.graph).output).toMatchObject({ records: [{ title: "Hello 2008", meta: { score: 7 } }] });
  });

  it("maps textinput, urlinput, and numberinput to params", () => {
    const result = imported({
      modules: [
        { type: "textinput", id: "sw-2", conf: { name: conf("q"), prompt: conf("Search"), default: conf("ruby") } },
        { type: "urlinput", id: "sw-3", conf: { name: conf("feed") } },
        { type: "numberinput", id: "sw-4", conf: { name: conf("n"), default: { type: "number", value: "abc" } } },
        { type: "numberinput", id: "sw-5", conf: { name: conf("k"), default: { type: "number", value: "25" } } },
        fetchModule(),
        outputModule,
      ],
      wires: [wire("_w1", "sw-1", "_OUTPUT")],
    });
    expect(nodeOf(result, "sw-2").config).toEqual({ name: "q", type: "string", default: "ruby", description: "Search" });
    expect(nodeOf(result, "sw-3").config).toEqual({ name: "feed", type: "string", default: "", description: "feed" });
    expect(nodeOf(result, "sw-4").config).toEqual({ name: "n", type: "number", default: 0, description: "n" });
    expect(nodeOf(result, "sw-5").config).toEqual({ name: "k", type: "number", default: 25, description: "k" });
    expect(result.validationErrors).toEqual([]);
  });

  it("binds terminal-wired textinput and numberinput values to {{paramName}} and keeps the wires", () => {
    const result = imported(
      chain(
        [
          {
            type: "filter",
            id: "sw-4",
            conf: {
              MODE: conf("permit"),
              COMBINE: conf("and"),
              RULE: [
                { field: conf("item.title"), op: conf("contains"), value: { type: "text", terminal: "RULE_1_value" } },
                { field: conf("item.points"), op: conf("greater"), value: { type: "number", terminal: "RULE_2_value" } },
              ],
            },
          },
        ],
        [
          { type: "textinput", id: "sw-2", conf: { name: conf("word"), default: conf("Git") } },
          { type: "numberinput", id: "sw-3", conf: { name: conf("min"), default: conf("100") } },
        ],
        [wire("_w8", "sw-2", "sw-4", "RULE_1_value"), wire("_w9", "sw-3", "sw-4", "RULE_2_value")],
      ),
      { seedRecords: STORIES },
    );
    expect(nodeOf(result, "sw-4").config).toEqual({
      combinator: "and",
      predicates: [
        { field: "title", op: "contains", value: "{{word}}" },
        { field: "points", op: "gt", value: "{{min}}" },
      ],
    });
    const filterId = result.report.nodeIdMap["sw-4"];
    expect(result.graph.edges.filter((e) => e.target === filterId).map((e) => e.source).sort()).toEqual(["sw-1", "sw-2", "sw-3"]);
    expect(result.validationErrors).toEqual([]);
    const titles = (params: { [k: string]: string | number }) =>
      ((executePipe(result.graph, params).output as { records: Record[] }).records).map((r) => r.title);
    expect(titles({})).toEqual(["Why Git beats SVN", "GitHub launches"]);
    expect(titles({ word: "SVN", min: 50 })).toEqual(["Why Git beats SVN", "Why Git beats SVN (repost)"]);
  });

  it("translates filter permit mode and coerces numeric literals for ordering ops", () => {
    const result = imported(
      chain([
        {
          type: "filter",
          id: "sw-2",
          conf: {
            MODE: conf("permit"),
            COMBINE: conf("or"),
            RULE: [
              { field: conf("item.points"), op: conf("greaterorequal"), value: conf("600") },
              { field: conf("item.title"), op: conf("matches"), value: conf("^Show HN") },
              { field: conf("item.url"), op: conf("is"), value: conf("http://c.example/git") },
            ],
          },
        },
      ]),
      { seedRecords: STORIES },
    );
    expect(nodeOf(result, "sw-2").config).toEqual({
      combinator: "or",
      predicates: [
        { field: "points", op: "gte", value: 600 },
        { field: "title", op: "regex", value: "^Show HN" },
        { field: "url", op: "eq", value: "http://c.example/git" },
      ],
    });
    const out = executePipe(result.graph).output as { records: Record[] };
    expect(out.records.map((r) => r.points)).toEqual([340, 220, 90, 610, 700]);
  });

  it("applies De Morgan in block mode and partitions the stream with permit mode", () => {
    const rules = [
      { field: conf("item.title"), op: conf("contains"), value: conf("Git") },
      { field: conf("item.points"), op: conf("less"), value: conf("200") },
    ];
    const run = (mode: string, combine: string): Record[] => {
      const result = imported(chain([{ type: "filter", id: "sw-2", conf: { MODE: conf(mode), COMBINE: conf(combine), RULE: rules } }]), {
        seedRecords: STORIES,
      });
      expect(result.validationErrors).toEqual([]);
      return (executePipe(result.graph).output as { records: Record[] }).records;
    };
    const blockAnd = imported(chain([{ type: "filter", id: "sw-2", conf: { MODE: conf("block"), COMBINE: conf("and"), RULE: rules } }]));
    expect(nodeOf(blockAnd, "sw-2").config).toEqual({
      combinator: "or",
      predicates: [
        { field: "title", op: "not_contains", value: "Git" },
        { field: "points", op: "gte", value: 200 },
      ],
    });
    for (const combine of ["and", "or"]) {
      const permitted = run("permit", combine);
      const blocked = run("block", combine);
      expect(permitted.length + blocked.length).toBe(STORIES.length);
      expect([...permitted, ...blocked].map((r) => r.title).sort()).toEqual(STORIES.map((r) => r.title).sort());
    }
    expect(run("block", "and").map((r) => r.title)).not.toContain("Why Git beats SVN (repost)");
  });

  it("inverts every comparison op in block mode and warns about regex inversion", () => {
    const ops = ["contains", "doesnotcontain", "is", "equals", "isnot", "greater", "greaterorequal", "less", "lessorequal"];
    const expected = ["not_contains", "contains", "neq", "neq", "eq", "lte", "lt", "gte", "gt"];
    const result = imported(
      chain([
        {
          type: "filter",
          id: "sw-2",
          conf: {
            MODE: conf("block"),
            COMBINE: conf("or"),
            RULE: [...ops.map((op) => ({ field: conf("item.x"), op: conf(op), value: conf("1") })), { field: conf("item.title"), op: conf("matches"), value: conf("hiring") }],
          },
        },
      ]),
      { seedRecords: STORIES },
    );
    const config = nodeOf(result, "sw-2").config as { combinator: string; predicates: { op: string; value: Json }[] };
    expect(config.combinator).toBe("and");
    expect(config.predicates.map((p) => p.op)).toEqual([...expected, "regex"]);
    expect(config.predicates.at(-1)?.value).toBe("^(?![\\s\\S]*(?:hiring))");
    expect(result.report.warnings.some((w) => w.includes("\"matches\" has no direct inverse"))).toBe(true);
    expect(result.validationErrors).toEqual([]);

    const regexOnly = imported(
      chain([{ type: "filter", id: "sw-2", conf: { MODE: conf("block"), RULE: { field: conf("item.title"), op: conf("matches"), value: conf("hiring") } } }]),
      { seedRecords: STORIES },
    );
    const titles = (executePipe(regexOnly.graph).output as { records: Record[] }).records.map((r) => r.title as string);
    expect(titles).toHaveLength(STORIES.length - 2);
    expect(titles.some((t) => t.includes("hiring"))).toBe(false);

    const tooLong = imported(chain([{ type: "filter", id: "sw-2", conf: { MODE: conf("block"), RULE: { field: conf("t"), op: conf("matches"), value: conf("a".repeat(250)) } } }]));
    expect((nodeOf(tooLong, "sw-2").config as { predicates: unknown[] }).predicates).toEqual([]);
    expect(tooLong.report.warnings.some((w) => w.includes("cannot be inverted"))).toBe(true);
  });

  it("maps uniq to dedupe and sort to sort", () => {
    const result = imported(
      chain([
        { type: "uniq", id: "sw-2", conf: { field: conf("item.url") } },
        { type: "sort", id: "sw-3", conf: { KEY: [{ field: conf("item.points"), dir: conf("DESC") }] } },
      ]),
      { seedRecords: STORIES },
    );
    expect(nodeOf(result, "sw-2")).toMatchObject({ kind: "dedupe", config: { field: "url", keep: "first" } });
    expect(nodeOf(result, "sw-3")).toMatchObject({ kind: "sort", config: { field: "points", direction: "desc" } });
    const records = (executePipe(result.graph).output as { records: Record[] }).records;
    expect(records).toHaveLength(STORIES.length - 1);
    expect(records[0]?.points).toBe(700);
    const asc = imported(chain([{ type: "sort", id: "sw-3", conf: { KEY: { field: conf("title"), dir: conf("ASC") } } }]));
    expect(nodeOf(asc, "sw-3").config).toEqual({ field: "title", direction: "asc" });
  });

  it("folds truncate into an upstream sort, or creates an order-keeping sort with limit", () => {
    const folded = imported(
      chain([
        { type: "sort", id: "sw-2", conf: { KEY: [{ field: conf("item.points"), dir: conf("DESC") }] } },
        { type: "truncate", id: "sw-3", conf: { count: { type: "number", value: "3" } } },
      ]),
      { seedRecords: STORIES },
    );
    expect(folded.graph.nodes.map((n) => n.kind)).toEqual(["source", "sort", "output"]);
    expect(nodeOf(folded, "sw-3").id).toBe(folded.report.nodeIdMap["sw-2"]);
    expect(nodeOf(folded, "sw-2").config).toEqual({ field: "points", direction: "desc", limit: 3 });
    expect(folded.validationErrors).toEqual([]);
    expect((executePipe(folded.graph).output as { records: Record[] }).records.map((r) => r.points)).toEqual([700, 610, 500]);

    const standalone = imported(
      chain(
        [{ type: "truncate", id: "sw-3", conf: { count: { type: "number", terminal: "count" } } }],
        [{ type: "numberinput", id: "sw-9", conf: { name: conf("howMany"), default: conf("2") } }],
        [wire("_w9", "sw-9", "sw-3", "count")],
      ),
      { seedRecords: STORIES },
    );
    const sort = nodeOf(standalone, "sw-3");
    expect(sort).toMatchObject({ kind: "sort", config: { direction: "asc", limit: "{{howMany}}" } });
    expect(standalone.graph.edges.some((e) => e.source === "sw-9" && e.target === sort.id)).toBe(true);
    expect(standalone.validationErrors).toEqual([]);
    const titles = (p: { [k: string]: number }) => (executePipe(standalone.graph, p).output as { records: Record[] }).records.map((r) => r.title);
    expect(titles({})).toEqual(STORIES.slice(0, 2).map((r) => r.title));
    expect(titles({ howMany: 4 })).toEqual(STORIES.slice(0, 4).map((r) => r.title));

    const tail2 = imported(chain([{ type: "tail", id: "sw-3", conf: { count: conf("2") } }]), { seedRecords: STORIES });
    expect(tail2.validationErrors).toEqual([]);
    expect(nodeOf(tail2, "sw-3")).toMatchObject({ kind: "sort", config: { limit: 2, slice: "tail" } });
    expect((executePipe(tail2.graph).output as { records: Record[] }).records.map((r) => r.title)).toEqual(
      STORIES.slice(-2).map((r) => r.title),
    );

    const tail0 = imported(chain([{ type: "tail", id: "sw-3", conf: { count: conf("0") } }]), { seedRecords: STORIES });
    expect((executePipe(tail0.graph).output as { records: Record[] }).records).toEqual([]);

    const tailAll = imported(chain([{ type: "tail", id: "sw-3", conf: { count: conf("99") } }]), { seedRecords: STORIES });
    expect((executePipe(tailAll.graph).output as { records: Record[] }).records.map((r) => r.title)).toEqual(
      STORIES.map((r) => r.title),
    );

    const sortedTail = imported(
      chain([
        { type: "sort", id: "sw-2", conf: { KEY: [{ field: conf("item.points"), dir: conf("DESC") }] } },
        { type: "tail", id: "sw-3", conf: { count: conf("2") } },
      ]),
      { seedRecords: STORIES },
    );
    expect(nodeOf(sortedTail, "sw-2").config).toEqual({ field: "points", direction: "desc", limit: 2, slice: "tail" });
    const descPoints = STORIES.map((s) => s.points as number).sort((a, b) => b - a);
    expect((executePipe(sortedTail.graph).output as { records: Record[] }).records.map((r) => r.points)).toEqual(descPoints.slice(-2));
  });

  it("imports a real-structure fetch -> filter -> sort -> output pipe with zero warnings when seeded", () => {
    const working = {
      modules: [
        { type: "fetch", id: "sw-1", conf: { URL: [{ type: "url", value: "http://example.com/feed.xml" }] } },
        {
          type: "filter",
          id: "sw-2",
          conf: {
            MODE: conf("permit"),
            COMBINE: conf("and"),
            RULE: [{ field: conf("item.points"), op: conf("greaterorequal"), value: conf("200") }],
          },
        },
        { type: "sort", id: "sw-3", conf: { KEY: [{ field: conf("item.points"), dir: conf("DESC") }] } },
        outputModule,
      ],
      wires: [
        wire("_w1", "sw-1", "sw-2"),
        wire("_w2", "sw-2", "sw-3"),
        wire("_w3", "sw-3", "_OUTPUT"),
      ],
    };
    const result = imported(working, { seedRecords: STORIES });
    expect(result.validationErrors).toEqual([]);
    expect(result.report.warnings).toEqual([]);
    const expectedPoints = STORIES.map((s) => s.points as number)
      .filter((p) => p >= 200)
      .sort((a, b) => b - a);
    expect((executePipe(result.graph).output as { records: Record[] }).records.map((r) => r.points)).toEqual(expectedPoints);
  });

  it("maps rename and copy rules to a transform", () => {
    const result = imported(
      chain([
        {
          type: "rename",
          id: "sw-2",
          conf: {
            RULE: [
              { field: conf("item.title"), op: conf("rename"), newval: conf("headline") },
              { field: conf("item.points"), op: conf("copy"), newval: conf("score") },
            ],
          },
        },
      ]),
      { seedRecords: STORIES.slice(0, 1) },
    );
    expect(nodeOf(result, "sw-2").config).toEqual({
      operations: [
        { op: "rename", from: "title", to: "headline" },
        { op: "coalesce", target: "score", sources: ["points"] },
      ],
    });
    expect((executePipe(result.graph).output as { records: Record[] }).records).toEqual([
      { url: "http://a.example/lisp", points: 340, headline: "Show HN: A tiny Lisp", score: 340 },
    ]);
  });

  it("maps union and orders inputs by Yahoo terminal", () => {
    const result = imported(
      {
        modules: [
          { type: "itembuilder", id: "sw-c", conf: { attrs: { key: conf("n"), value: conf("third") } } },
          { type: "itembuilder", id: "sw-a", conf: { attrs: { key: conf("n"), value: conf("first") } } },
          { type: "itembuilder", id: "sw-b", conf: { attrs: { key: conf("n"), value: conf("second") } } },
          { type: "union", id: "sw-u", conf: {} },
          outputModule,
        ],
        wires: [
          wire("_w1", "sw-c", "sw-u", "_OTHER2"),
          wire("_w2", "sw-b", "sw-u", "_OTHER"),
          wire("_w3", "sw-a", "sw-u", "_INPUT"),
          wire("_w4", "sw-u", "_OUTPUT"),
        ],
      },
    );
    expect(nodeOf(result, "sw-u")).toMatchObject({ kind: "union", config: {} });
    expect(result.validationErrors).toEqual([]);
    expect((executePipe(result.graph).output as { records: Record[] }).records.map((r) => r.n)).toEqual(["first", "second", "third"]);
  });

  it("maps _OUTPUT to a summary output with resurrection metadata", () => {
    const result = imported(chain([]), { name: "Feed digest" });
    expect(nodeOf(result, "_OUTPUT")).toMatchObject({
      kind: "output",
      config: { name: "Feed digest", shape: "summary", metadata: { resurrectedFrom: "yahoo-pipes", sourceUrls: ["http://example.com/feed.rss"] } },
    });
    expect(executePipe(result.graph).output).toEqual({
      summary: { name: "Feed digest", count: 0, resurrectedFrom: "yahoo-pipes", sourceUrls: ["http://example.com/feed.rss"] },
      records: [],
    });
  });
});

describe("importYahooPipe: legacy modules and layout", () => {
  it("bypasses single-input legacy modules and omits sourceless ones with warnings", () => {
    const result = imported(
      {
        modules: [
          fetchModule(),
          { type: "loop", id: "sw-2", conf: { embed: { value: { type: "yql" } } } },
          { type: "yql", id: "sw-3", conf: {} },
          { type: "flickr", id: "sw-4", conf: {} },
          { type: "union", id: "sw-5", conf: {} },
          outputModule,
        ],
        wires: [
          wire("_w1", "sw-1", "sw-2"),
          wire("_w2", "sw-2", "sw-3"),
          wire("_w3", "sw-3", "sw-5"),
          wire("_w4", "sw-4", "sw-5", "_OTHER"),
          wire("_w5", "sw-5", "_OUTPUT"),
          { id: "_w6", src: { moduleid: "ghost" }, tgt: { moduleid: "_OUTPUT" } },
        ],
      },
      { seedRecords: [{ a: 1 }] },
    );
    expect(result.report.skippedModules).toEqual(["sw-2", "sw-3", "sw-4"]);
    expect(result.report.warnings.filter((w) => w.includes("was bypassed"))).toHaveLength(2);
    expect(result.report.warnings.some((w) => w.includes("flickr module \"sw-4\" was omitted"))).toBe(true);
    expect(result.report.warnings.some((w) => w.startsWith("wires[5]"))).toBe(true);
    expect(result.graph.nodes.map((n) => n.id)).toEqual(["sw-1", "sw-5", "_OUTPUT"]);
    expect(result.graph.edges).toEqual([
      { id: "e01", source: "sw-5", target: "_OUTPUT" },
      { id: "e02", source: "sw-1", target: "sw-5" },
    ]);
    expect(result.validationErrors).toEqual([]);
    expect(executePipe(result.graph).output).toMatchObject({ records: [{ a: 1 }] });
  });

  it("reports remaining validation errors instead of throwing", () => {
    const result = imported({ modules: [fetchModule()], wires: [] });
    expect(result.validationErrors.map((e) => e.code)).toEqual(["OUTPUT_COUNT"]);
  });

  it("preserves spacious Yahoo layout coordinates relative to the top-left", () => {
    const working = { ...chain([{ type: "uniq", id: "sw-2", conf: { field: conf("url") } }]), layout: [
      { id: "sw-1", xy: [100, 50] },
      { id: "sw-2", xy: [400, 50] },
      { id: "_OUTPUT", xy: [700, 250] },
    ] };
    expect(imported(working).graph.nodes.map((n) => n.position)).toEqual([
      { x: 40, y: 40 },
      { x: 340, y: 40 },
      { x: 640, y: 240 },
    ]);
  });

  it("lays out cramped or missing coordinates in non-overlapping left-to-right rows", () => {
    const result = imported(CLASSIC_2008_YAHOO_PIPE_JSON);
    const positions = result.graph.nodes.map((n) => n.position as { x: number; y: number });
    for (let i = 0; i < positions.length; i++) {
      for (let j = i + 1; j < positions.length; j++) {
        const a = positions[i] as { x: number; y: number };
        const b = positions[j] as { x: number; y: number };
        expect(Math.abs(a.x - b.x) >= 200 || Math.abs(a.y - b.y) >= 110).toBe(true);
      }
    }
    const byKind = (kind: string) => result.graph.nodes.filter((n) => n.kind === kind).map((n) => n.position?.y);
    expect(new Set(byKind("param"))).toEqual(new Set([40]));
    const flow = result.graph.nodes.filter((n) => n.kind !== "param").map((n) => n.position as { x: number; y: number });
    expect(flow.map((p) => p.y)).toEqual(flow.map(() => 200));
    expect(flow.map((p) => p.x)).toEqual([...flow.map((p) => p.x)].sort((a, b) => a - b));
  });
});

describe("CLASSIC_2008_YAHOO_PIPE_JSON end-to-end resurrection", () => {
  it("is an authentic PIPE.working envelope with a stringified working graph", () => {
    const envelope = JSON.parse(CLASSIC_2008_YAHOO_PIPE_JSON) as { PIPE: { working: unknown }; title: string };
    expect(typeof envelope.PIPE.working).toBe("string");
    const working = JSON.parse(envelope.PIPE.working as string) as { modules: { type: string }[] };
    expect(working.modules.map((m) => m.type)).toEqual(["fetch", "textinput", "numberinput", "filter", "uniq", "sort", "truncate", "output"]);
    expect(envelope.title).toBe("2008 Tech Feed Aggregator");
  });

  it("imports, validates, executes, compiles, and answers MCP with bit-for-bit parity", async () => {
    const result = imported(CLASSIC_2008_YAHOO_PIPE_JSON, { seedRecords: STORIES });
    const { graph } = result;
    expect(result.validationErrors).toEqual([]);
    expect(validateGraph(graph)).toEqual([]);
    expect(result.report.warnings).toEqual([]);
    expect(result.report.sourceUrls).toEqual(["http://news.ycombinator.com/rss", "http://www.reddit.com/r/programming/.rss"]);
    expect(graph.id).toBe("TechFeedAggregator2008");
    expect(graph.nodes.map((n) => [n.id, n.kind])).toEqual([
      ["sw-101", "source"],
      ["sw-102", "param"],
      ["sw-103", "param"],
      ["sw-104", "filter"],
      ["sw-105", "dedupe"],
      ["sw-106", "sort"],
      ["_OUTPUT", "output"],
    ]);
    expect(nodeOf(result, "sw-104").config).toEqual({
      combinator: "and",
      predicates: [
        { field: "title", op: "not_contains", value: "{{excludeKeyword}}" },
        { field: "points", op: "gte", value: "{{minPoints}}" },
      ],
    });
    expect(nodeOf(result, "sw-106").config).toEqual({ field: "points", direction: "desc", limit: 10 });
    expect(deriveInputSchema(graph).properties).toEqual({
      excludeKeyword: { type: "string", default: "hiring", description: "Drop stories whose title contains" },
      minPoints: { type: "number", default: 100, description: "Minimum points" },
    });

    const defaults = executePipe(graph);
    expect(defaults.errors).toEqual([]);
    const out = defaults.output as { summary: { count: number }; records: Record[] };
    expect(out.summary).toMatchObject({ name: "2008 Tech Feed Aggregator", count: 10, resurrectedFrom: "yahoo-pipes" });
    expect(out.records.map((r) => r.points)).toEqual([700, 610, 450, 410, 340, 320, 290, 220, 180, 150]);
    expect(out.records.some((r) => String(r.title).includes("hiring"))).toBe(false);

    const compiled = compileStandaloneMcpServer(graph);
    if (!compiled.ok) throw new Error("compile failed: " + JSON.stringify(compiled.errors));
    const session = await importSource<SessionModule>(extractMcpSessionModule(compiled.artifact.files.standaloneServer.contents));
    session.resetMcpSession();
    const init = session.handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: graph.id } } });
    expect(session.handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(session.handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(session.handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" })).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: { tools: [{ name: compiled.artifact.toolName, description: graph.description, inputSchema: deriveInputSchema(graph) }] },
    });

    const cases: { [name: string]: string | number }[] = [{}, { excludeKeyword: "Git", minPoints: 50 }, { minPoints: 1000 }, { excludeKeyword: "", minPoints: 0 }];
    let id = 10;
    for (const args of cases) {
      const reply = session.handleMcpMessage({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: session.TOOL_NAME, arguments: args } });
      const resultBody = reply?.result as { isError?: boolean; content: { type: string; text: string }[] };
      expect(resultBody.isError).toBeUndefined();
      const text = (resultBody.content[0] as { text: string }).text;
      const expected = executePipe(graph, args).output;
      expect(text).toBe(JSON.stringify(expected));
      expect(compareOutputs(expected, JSON.parse(text) as Json)).toEqual({ parity: true, outputHash: expect.any(String) });
    }
  });
});
