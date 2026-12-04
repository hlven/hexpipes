// Safe registry over the bundled `.hexpipe.json` files.
//
// Pipe ids come from MCP clients, so they are checked before any file-system
// call: ids containing `/`, `\`, or `..` are rejected outright, and a file is
// only read when its id appears in the whitelist built from `readdir`. Only
// regular files are listed or read (no symlinks, directories, or devices).
// File-system errors are logged to stderr and replaced with client-safe
// messages, so absolute host paths never reach MCP clients.
import { lstat, readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { GRAPH_ID_PATTERN, deserializePipe } from "@hexpipes/engine";
import type { PipeGraph } from "@hexpipes/engine";

export const PIPE_FILE_SUFFIX = ".hexpipe.json";

/** `packages/mcp-server/pipes`, resolved from this module (works from `src/` and `dist/`). */
export const DEFAULT_PIPES_DIR = fileURLToPath(new URL("../pipes/", import.meta.url));

/** The file-type checks the registry needs from a directory entry or `lstat` result. */
export type PipeFileType = {
  isFile(): boolean;
  isSymbolicLink(): boolean;
};

export type PipeDirEntry = PipeFileType & { name: string };

/** The file-system calls the registry needs; injectable so tests can observe them. */
export type PipeFs = {
  readdir(dir: string): Promise<PipeDirEntry[]>;
  lstat(path: string): Promise<PipeFileType>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
};

const nodeFs: PipeFs = {
  readdir: (dir) => readdir(dir, { withFileTypes: true }),
  lstat: (path) => lstat(path),
  readFile: (path, encoding) => readFile(path, encoding),
};

/** A registry failure whose `message` is safe to show to MCP clients. */
export class PipeRegistryError extends Error {
  override readonly name = "PipeRegistryError";
}

export type LoadPipeResult =
  | { ok: true; graph: PipeGraph }
  | { ok: false; message: string };

function isRegularFile(entry: PipeFileType): boolean {
  return entry.isFile() && !entry.isSymbolicLink();
}

function logInternal(context: string, error: unknown): void {
  const detail = error instanceof Error && error.stack ? error.stack : String(error);
  process.stderr.write("[hexpipes-mcp] " + context + ": " + detail + "\n");
}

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

  /**
   * Ids of every regular `.hexpipe.json` file in the pipes directory, sorted.
   * Throws `PipeRegistryError` (client-safe message) when the directory cannot be read.
   */
  async listIds(): Promise<string[]> {
    let entries: PipeDirEntry[];
    try {
      entries = await this.fs.readdir(this.dir);
    } catch (error) {
      logInternal("reading the pipes directory failed", error);
      throw new PipeRegistryError("The pipes directory could not be read.");
    }
    return entries
      .filter((entry) => isRegularFile(entry) && entry.name.endsWith(PIPE_FILE_SUFFIX))
      .map((entry) => entry.name.slice(0, -PIPE_FILE_SUFFIX.length))
      .filter((id) => unsafePipeIdReason(id) === null)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Loads one pipe by id. Unsafe ids are rejected before the file system is touched. */
  async load(id: unknown): Promise<LoadPipeResult> {
    const unsafe = unsafePipeIdReason(id);
    if (unsafe) return { ok: false, message: unsafe };
    const pipeId = id as string;
    let ids: string[];
    try {
      ids = await this.listIds();
    } catch (error) {
      if (error instanceof PipeRegistryError) return { ok: false, message: error.message };
      throw error;
    }
    if (!ids.includes(pipeId)) {
      return {
        ok: false,
        message: "Unknown pipe id " + JSON.stringify(pipeId) + ". Available pipes: " + (ids.join(", ") || "(none)") + ".",
      };
    }
    const unreadable = { ok: false, message: "Pipe " + JSON.stringify(pipeId) + " could not be read." } as const;
    const path = join(this.dir, pipeId + PIPE_FILE_SUFFIX);
    let text: string;
    try {
      // Re-check right before reading: the entry may have changed since readdir.
      if (!isRegularFile(await this.fs.lstat(path))) {
        process.stderr.write("[hexpipes-mcp] refusing to read non-regular pipe entry " + JSON.stringify(pipeId) + "\n");
        return unreadable;
      }
      text = await this.fs.readFile(path, "utf8");
    } catch (error) {
      logInternal("reading pipe " + JSON.stringify(pipeId) + " failed", error);
      return unreadable;
    }
    const parsed = deserializePipe(text);
    if (!parsed.ok) {
      return { ok: false, message: "Pipe " + JSON.stringify(pipeId) + " failed to load: " + parsed.error.code + ": " + parsed.error.message };
    }
    return { ok: true, graph: parsed.graph };
  }
}
