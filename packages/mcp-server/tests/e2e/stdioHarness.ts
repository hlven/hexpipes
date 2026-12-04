// Spawns a compiled standalone `<pipe-id>-mcp.mjs` with plain `node` in an
// isolated temp directory (no package.json, no node_modules) and talks
// newline-delimited JSON-RPC to it.
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export type JsonRpcId = string | number | null;
export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
};

const DEFAULT_TIMEOUT_MS = 10_000;

export class StdioSession {
  /** Every stdout line, in arrival order. */
  readonly stdoutLines: string[] = [];
  stderr = "";
  private readonly waiters = new Map<string, (msg: JsonRpcResponse) => void>();
  private readonly unclaimed = new Map<string, JsonRpcResponse>();
  private exited = false;

  private constructor(
    readonly dir: string,
    readonly file: string,
    private readonly child: ChildProcessWithoutNullStreams,
  ) {
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => this.onLine(line));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });
    child.on("exit", () => {
      this.exited = true;
    });
  }

  /** Writes `source` to `<dir>/<fileName>` in a fresh temp dir and starts it with `process.execPath`. */
  static async start(fileName: string, source: string): Promise<StdioSession> {
    // The directory name contains a space and `#` to exercise the entry-point guard on awkward paths.
    const dir = await mkdtemp(join(tmpdir(), "hexpipes e2e #"));
    const file = join(dir, fileName);
    await writeFile(file, source, "utf8");
    const entries = (await readdir(dir)).sort();
    if (entries.length !== 1 || entries[0] !== fileName) throw new Error("temp dir is not isolated: " + entries.join(", "));
    const child = spawn(process.execPath, [file], { cwd: dir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    return new StdioSession(dir, file, child);
  }

  private onLine(line: string): void {
    this.stdoutLines.push(line);
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return; // reported by the caller's stdout-hygiene assertion
    }
    const key = JSON.stringify(msg.id ?? null);
    const waiter = this.waiters.get(key);
    if (waiter) {
      this.waiters.delete(key);
      waiter(msg);
    } else {
      this.unclaimed.set(key, msg);
    }
  }

  /** Writes one raw line (a newline is appended). */
  writeLine(line: string): void {
    this.child.stdin.write(line + "\n");
  }

  notify(method: string, params?: unknown): void {
    this.writeLine(JSON.stringify(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params }));
  }

  /** Waits for the response whose id equals `id` (use `null` for parse errors). */
  waitFor(id: JsonRpcId, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<JsonRpcResponse> {
    const key = JSON.stringify(id);
    const ready = this.unclaimed.get(key);
    if (ready) {
      this.unclaimed.delete(key);
      return Promise.resolve(ready);
    }
    if (this.waiters.has(key)) return Promise.reject(new Error("already waiting for id " + key));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(key);
        reject(new Error("timed out after " + timeoutMs + "ms waiting for id " + key + "; stderr:\n" + this.stderr));
      }, timeoutMs);
      this.waiters.set(key, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
  }

  request(id: Exclude<JsonRpcId, null>, method: string, params?: unknown, timeoutMs?: number): Promise<JsonRpcResponse> {
    const pending = this.waitFor(id, timeoutMs);
    this.writeLine(JSON.stringify(params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params }));
    return pending;
  }

  /** Closes stdin, waits for exit (killing on timeout), and removes the temp dir. */
  async close(timeoutMs = 5_000): Promise<void> {
    if (!this.exited) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.child.kill();
          resolve();
        }, timeoutMs);
        this.child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        this.child.stdin.end();
      });
    }
    await rm(this.dir, { recursive: true, force: true });
  }
}
