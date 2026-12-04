import { lstat, readdir, readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  NODE_KINDS,
  PREDICATE_OPS,
  deriveInputSchema,
  executePipe,
  kahnSort,
  serializePipe,
  validateGraph,
} from "@hexpipes/engine";
import type { Json, PipeGraph } from "@hexpipes/engine";
import { PipeRegistry, PipeRegistryError } from "../src/pipes.js";
import type { PipeDirEntry, PipeFs } from "../src/pipes.js";
import { compilePipeToMcp, inspectPipe, listPipes, runPipe, validatePipe } from "../src/tools.js";
import type { ToolResult } from "../src/tools.js";
import { PIPES_DIR, PRESET_IDS, loadAllPresets, paramNodesOf, paramVariants, wrongTypeValue } from "./helpers.js";

function value<T>(result: ToolResult<T>): T {
  if (result.isError) throw new Error("expected success, got: " + result.message);
  return result.value;
}

function errorMessage<T>(result: ToolResult<T>): string {
  if (!result.isError) throw new Error("expected isError result");
  return result.message;
}

function outputRecords(output: Json | null): Json[] {
  if (Array.isArray(output)) return output;
  if (output && typeof output === "object" && Array.isArray(output.records)) return output.records;
  throw new Error("output has no records");
}

function spyFs(): PipeFs & {
  readdir: ReturnType<typeof vi.fn>;
  lstat: ReturnType<typeof vi.fn>;
  readFile: ReturnType<typeof vi.fn>;
} {
  return {
    readdir: vi.fn((dir: string) => readdir(dir, { withFileTypes: true })),
    lstat: vi.fn((path: string) => lstat(path)),
    readFile: vi.fn((path: string, encoding: "utf8") => readFile(path, encoding)),
  };
}

function entry(name: string, type: "file" | "dir" | "symlink"): PipeDirEntry {
  return { name, isFile: () => type === "file", isSymbolicLink: () => type === "symlink" };
}

const HOST_PATH = "C:\\Users\\someone\\secret\\pipes\\x.hexpipe.json";

function hostPathError(): Error {
  return Object.assign(new Error("EACCES: permission denied, open '" + HOST_PATH + "'"), { code: "EACCES", path: HOST_PATH });
}

const registry = new PipeRegistry();
const presets = loadAllPresets();

describe("bundled presets", () => {
  it("ships exactly the four presets, each file named after its graph id", () => {
    expect(presets.map((g) => g.id)).toEqual([...PRESET_IDS]);
  });

  it.each(presets.map((g) => [g.id, g] as const))("%s validates with zero errors", (_id, graph) => {
    expect(validateGraph(graph)).toEqual([]);
  });

  it.each(presets.map((g) => [g.id, g] as const))("%s has a param node, canvas positions, and 20-200 records per source", (_id, graph) => {
    expect(paramNodesOf(graph).length).toBeGreaterThanOrEqual(1);
    for (const node of graph.nodes) expect(node.position).toBeDefined();
    let total = 0;
    for (const node of graph.nodes) {
      if (node.kind !== "source") continue;
      expect(node.config.records.length).toBeGreaterThanOrEqual(18);
      total += node.config.records.length;
    }
    expect(total).toBeGreaterThanOrEqual(20);
    expect(total).toBeLessThanOrEqual(200);
  });

  it.each(presets.map((g) => [g.id, g] as const))("%s produces non-empty output with default params", (_id, graph) => {
    const result = executePipe(graph, {});
    expect(result.errors).toEqual([]);
    expect(outputRecords(result.output).length).toBeGreaterThan(0);
  });

  it("together cover all 9 node kinds and all 12 predicate ops", () => {
    const kinds = new Set<string>();
    const ops = new Set<string>();
    for (const graph of presets) {
      for (const node of graph.nodes) {
        kinds.add(node.kind);
        if (node.kind === "filter") for (const p of node.config.predicates) ops.add(p.op);
      }
    }
    expect([...kinds].sort()).toEqual([...NODE_KINDS].sort());
    expect([...ops].sort()).toEqual([...PREDICATE_OPS].sort());
  });

  it("files are in canonical serializer format", async () => {
    for (const graph of presets) {
      const text = await readFile(PIPES_DIR + "/" + graph.id + ".hexpipe.json", "utf8");
      expect(text.replace(/\r\n?/g, "\n").trimEnd()).toBe(serializePipe(graph));
    }
  });
});

describe("PipeRegistry", () => {
  it.each(["../x", "a/b", "a\\b", "..", "../../etc/passwd", "..\\secrets", "x..y"])(
    "rejects %j without touching the file system",
    async (id) => {
      const fs = spyFs();
      const result = await new PipeRegistry(PIPES_DIR, fs).load(id);
      expect(result.ok).toBe(false);
      expect(fs.readdir).not.toHaveBeenCalled();
      expect(fs.readFile).not.toHaveBeenCalled();
    },
  );

  it("rejects non-string and empty ids without touching the file system", async () => {
    const fs = spyFs();
    const reg = new PipeRegistry(PIPES_DIR, fs);
    expect((await reg.load("")).ok).toBe(false);
    expect((await reg.load(42)).ok).toBe(false);
    expect(fs.readdir).not.toHaveBeenCalled();
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it("reads only whitelisted files", async () => {
    const fs = spyFs();
    const reg = new PipeRegistry(PIPES_DIR, fs);
    const missing = await reg.load("no-such-pipe");
    expect(missing.ok).toBe(false);
    expect(fs.readdir).toHaveBeenCalledTimes(1);
    expect(fs.readFile).not.toHaveBeenCalled();
    const found = await reg.load("github-issue-triage");
    expect(found.ok).toBe(true);
    expect(fs.readFile).toHaveBeenCalledTimes(1);
  });

  it("lists ids sorted", async () => {
    expect(await registry.listIds()).toEqual([...PRESET_IDS]);
  });

  it("lists and reads only regular files, never symlinks or directories", async () => {
    const fs: PipeFs = {
      readdir: vi.fn(async () => [
        entry("good.hexpipe.json", "file"),
        entry("linked.hexpipe.json", "symlink"),
        entry("folder.hexpipe.json", "dir"),
      ]),
      lstat: vi.fn(async () => ({ isFile: () => true, isSymbolicLink: () => false })),
      readFile: vi.fn(async () => serializePipe(presets[0] as PipeGraph)),
    };
    const reg = new PipeRegistry("/pipes", fs);
    expect(await reg.listIds()).toEqual(["good"]);
    for (const id of ["linked", "folder"]) {
      const result = await reg.load(id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("Available pipes: good.");
    }
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it("refuses an entry that became a symlink between readdir and read", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const fs: PipeFs = {
        readdir: vi.fn(async () => [entry("x.hexpipe.json", "file")]),
        lstat: vi.fn(async () => ({ isFile: () => false, isSymbolicLink: () => true })),
        readFile: vi.fn(async () => "{}"),
      };
      const result = await new PipeRegistry("/pipes", fs).load("x");
      expect(result).toEqual({ ok: false, message: 'Pipe "x" could not be read.' });
      expect(fs.readFile).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
    }
  });

  it("sanitizes file-system errors: host paths go to stderr, never to the client", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const readFails: PipeFs = {
        readdir: vi.fn(async () => [entry("x.hexpipe.json", "file")]),
        lstat: vi.fn(async () => ({ isFile: () => true, isSymbolicLink: () => false })),
        readFile: vi.fn(async () => {
          throw hostPathError();
        }),
      };
      const loaded = await new PipeRegistry("/pipes", readFails).load("x");
      expect(loaded).toEqual({ ok: false, message: 'Pipe "x" could not be read.' });

      const dirFails: PipeFs = {
        readdir: vi.fn(async () => {
          throw hostPathError();
        }),
        lstat: vi.fn(),
        readFile: vi.fn(),
      };
      const dirReg = new PipeRegistry("/pipes", dirFails);
      await expect(dirReg.listIds()).rejects.toBeInstanceOf(PipeRegistryError);
      const results = [
        await dirReg.load("x"),
        await listPipes(dirReg),
        await inspectPipe(dirReg, "x"),
        await runPipe(dirReg, "x", {}),
        await compilePipeToMcp(dirReg, "x"),
      ];
      for (const result of results) {
        const message = "message" in result ? String(result.message) : "";
        expect(message).toMatch(/could not be read/);
        expect(message).not.toContain(HOST_PATH);
        expect(message).not.toContain("EACCES");
      }
      const logged = stderr.mock.calls.map((call) => String(call[0])).join("");
      expect(logged).toContain(HOST_PATH);
    } finally {
      stderr.mockRestore();
    }
  });
});

describe("list_pipes", () => {
  it("returns id, name, description, and param names sorted by id", async () => {
    const { pipes, loadErrors } = value(await listPipes(registry));
    expect(loadErrors).toEqual([]);
    expect(pipes.map((p) => p.id)).toEqual([...PRESET_IDS]);
    for (const p of pipes) {
      const graph = presets.find((g) => g.id === p.id) as PipeGraph;
      expect(p.name).toBe(graph.name);
      expect(p.description).toBe(graph.description);
      expect(p.paramNames).toEqual(paramNodesOf(graph).map((n) => n.config.name).sort());
    }
    expect(pipes.find((p) => p.id === "github-issue-triage")?.paramNames).toEqual(["label", "minPriority"]);
  });
});

describe("inspect_pipe", () => {
  it.each(presets.map((g) => [g.id, g] as const))("%s returns nodes, edges, order, and inputSchema", async (id, graph) => {
    const inspected = value(await inspectPipe(registry, id));
    expect(inspected.nodes).toEqual(graph.nodes);
    expect(inspected.edges).toEqual(graph.edges);
    expect(inspected.order).toEqual(kahnSort(graph));
    expect(inspected.inputSchema).toEqual(deriveInputSchema(graph));
    expect(inspected.validationErrors).toEqual([]);
  });

  it("lists available ids for an unknown id", async () => {
    const message = errorMessage(await inspectPipe(registry, "nope"));
    for (const id of PRESET_IDS) expect(message).toContain(id);
  });

  it("rejects path traversal", async () => {
    expect(errorMessage(await inspectPipe(registry, "../package"))).toContain("path separators");
  });
});

describe("run_pipe", () => {
  for (const graph of presets) {
    it.each(paramVariants(graph).map((p) => [JSON.stringify(p), p] as const))(
      graph.id + " output equals executePipe for params %s",
      async (_label, params) => {
        const run = value(await runPipe(registry, graph.id, params));
        const expected = executePipe(graph, params);
        expect(expected.errors).toEqual([]);
        expect(run.output).toEqual(expected.output);
        expect(run.order).toEqual(expected.order);
        for (const [nodeId, trace] of Object.entries(expected.nodeTraces)) {
          expect(run.nodeSummary[nodeId]).toEqual({
            inCount: trace.inCount,
            outCount: trace.outCount,
            droppedCount: trace.droppedCount,
          });
        }
      },
    );
  }

  it("reports filter drops in nodeSummary", async () => {
    const run = value(await runPipe(registry, "github-issue-triage"));
    const filter = run.nodeSummary["open-labeled"];
    expect(filter?.inCount).toBe(36);
    expect((filter?.outCount ?? 0) + (filter?.droppedCount ?? 0)).toBe(36);
    expect(filter?.droppedCount).toBeGreaterThan(0);
  });

  it("returns isError for a param of the wrong type", async () => {
    for (const graph of presets) {
      const p = paramNodesOf(graph)[0];
      if (!p) continue;
      const message = errorMessage(await runPipe(registry, graph.id, { [p.config.name]: wrongTypeValue(p) }));
      expect(message).toContain("PARAM_TYPE_MISMATCH");
      expect(message).toContain(p.config.name);
    }
  });

  it("returns isError for a value outside an enum", async () => {
    const message = errorMessage(await runPipe(registry, "github-issue-triage", { label: "wontfix" }));
    expect(message).toContain("PARAM_ENUM_MISMATCH");
  });

  it("returns isError listing ids for an unknown pipe", async () => {
    expect(errorMessage(await runPipe(registry, "missing"))).toContain("github-issue-triage");
  });
});

describe("validate_pipe", () => {
  it("validates a bundled pipe by id", async () => {
    expect(value(await validatePipe(registry, { id: "cve-advisory-digest" }))).toEqual({
      id: "cve-advisory-digest",
      valid: true,
      errors: [],
    });
  });

  it("validates an inline graph given as text or object", async () => {
    const graph = presets[0] as PipeGraph;
    expect(value(await validatePipe(registry, { graph: serializePipe(graph) })).valid).toBe(true);
    const asObject = JSON.parse(serializePipe(graph)) as { [key: string]: unknown };
    expect(value(await validatePipe(registry, { graph: asObject })).valid).toBe(true);
  });

  it("reports a cycle in an inline graph", async () => {
    const cyclic = {
      version: 1,
      id: "loop",
      name: "Loop",
      description: "",
      nodes: [
        { id: "a", kind: "sort", config: { field: "x", direction: "asc" } },
        { id: "b", kind: "sort", config: { field: "x", direction: "asc" } },
        { id: "out", kind: "output", config: { name: "o", shape: "records" } },
      ],
      edges: [
        { id: "e1", source: "a", target: "b" },
        { id: "e2", source: "b", target: "a" },
        { id: "e3", source: "b", target: "out" },
      ],
    };
    const result = value(await validatePipe(registry, { graph: cyclic }));
    expect(result.valid).toBe(false);
    const cycle = result.errors.find((e) => e.code === "CYCLE_DETECTED");
    expect(cycle?.message).toBe("Cycle detected: a -> b -> a");
    expect(cycle?.cyclePath).toEqual(["a", "b", "a"]);
  });

  it("returns isError for unparseable text or an unsupported version", async () => {
    expect(errorMessage(await validatePipe(registry, { graph: "{not json" }))).toContain("PARSE_ERROR");
    expect(errorMessage(await validatePipe(registry, { graph: { version: 2 } }))).toContain("UNSUPPORTED_VERSION");
  });

  it("requires exactly one of id or graph", async () => {
    expect(errorMessage(await validatePipe(registry, {}))).toContain("exactly one");
    expect(errorMessage(await validatePipe(registry, { id: "x", graph: "{}" }))).toContain("exactly one");
  });
});

describe("compile_pipe_to_mcp", () => {
  it.each(presets.map((g) => [g.id, g] as const))("%s returns the export bundle in zip order", async (id, graph) => {
    const compiled = value(await compilePipeToMcp(registry, id));
    expect(compiled.toolName).toBe(id.replace(/[^A-Za-z0-9_]/g, "_"));
    expect(compiled.inputSchema).toEqual(deriveInputSchema(graph));
    expect(compiled.files.map((f) => f.path)).toEqual([
      id + "-mcp.mjs",
      id + ".hexpipe.json",
      ".kiro/settings/mcp.json",
      "power/POWER.md",
      "power/mcp.json",
    ]);
    expect(compiled.files[1]?.contents).toBe(serializePipe(graph));
    const snippet = JSON.parse(compiled.files[2]?.contents ?? "") as unknown;
    expect(snippet).toEqual({ mcpServers: { [id]: { command: "node", args: [id + "-mcp.mjs"] } } });
  });

  it("is deterministic across calls", async () => {
    const a = value(await compilePipeToMcp(registry, "hn-signal-alchemist"));
    const b = value(await compilePipeToMcp(registry, "hn-signal-alchemist"));
    expect(a).toEqual(b);
  });

  it("returns isError for an unknown pipe", async () => {
    expect(errorMessage(await compilePipeToMcp(registry, "ghost"))).toContain("Available pipes");
  });
});
