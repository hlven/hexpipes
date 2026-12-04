// Safe registry over the bundled `.hexpipe.json` files.
//
// Pipe ids come from MCP clients, so they are checked before any file-system
// call: ids containing `/`, `\`, or `..` are rejected outright, and a file is
// only read when its id appears in the whitelist built from `readdir`.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { GRAPH_ID_PATTERN, deserializePipe } from "@hexpipes/engine";
import type { PipeGraph } from "@hexpipes/engine";

export const PIPE_FILE_SUFFIX = ".hexpipe.json";

/** `packages/mcp-server/pipes`, resolved from this module (works from `src/` and `dist/`). */
export const DEFAULT_PIPES_DIR = fileURLToPath(new URL("../pipes/", import.meta.url));

/** The file-system calls the registry needs; injectable so tests can observe them. */
export type PipeFs = {
  readdir(dir: string): Promise<string[]>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
};

const nodeFs: PipeFs = {
  readdir: (dir) => readdir(dir),
  readFile: (path, encoding) => readFile(path, encoding),
};

export type LoadPipeResult =
  | { ok: true; graph: PipeGraph }
  | { ok: false; message: string };

/** Returns a rejection message for unsafe ids, or null when the id may be looked up. */
export function unsafePipeIdReason(id: unknown): string | null {
  if (typeof id !== "string" || id.length === 0) return "Pipe id must be a non-empty string.";
  if (id.includes("/") || id.includes("\\") || id.includes("..")) {
    return "Pipe id " + JSON.stringify(id) + " must not contain path separators or \"..\".";
  }
  if (!GRAPH_ID_PATTERN.test(id)) {
    return "Pipe id " + JSON.stringify(id) + " may only contain letters, digits, _, . and -.";
  }
  return null;
}

export class PipeRegistry {
  constructor(
    readonly dir: string = DEFAULT_PIPES_DIR,
    private readonly fs: PipeFs = nodeFs,
  ) {}

  /** Ids of every `.hexpipe.json` file in the pipes directory, sorted. */
  async listIds(): Promise<string[]> {
    const entries = await this.fs.readdir(this.dir);
    return entries
      .filter((name) => name.endsWith(PIPE_FILE_SUFFIX))
      .map((name) => name.slice(0, -PIPE_FILE_SUFFIX.length))
      .filter((id) => unsafePipeIdReason(id) === null)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Loads one pipe by id. Unsafe ids are rejected before the file system is touched. */
  async load(id: unknown): Promise<LoadPipeResult> {
    const unsafe = unsafePipeIdReason(id);
    if (unsafe) return { ok: false, message: unsafe };
    const pipeId = id as string;
    const ids = await this.listIds();
    if (!ids.includes(pipeId)) {
      return {
        ok: false,
        message: "Unknown pipe id " + JSON.stringify(pipeId) + ". Available pipes: " + (ids.join(", ") || "(none)") + ".",
      };
    }
    const text = await this.fs.readFile(join(this.dir, pipeId + PIPE_FILE_SUFFIX), "utf8");
    const parsed = deserializePipe(text);
    if (!parsed.ok) {
      return { ok: false, message: "Pipe " + JSON.stringify(pipeId) + " failed to load: " + parsed.error.code + ": " + parsed.error.message };
    }
    return { ok: true, graph: parsed.graph };
  }
}
