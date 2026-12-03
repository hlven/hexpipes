import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RUNNER_SOURCE } from "../src/index.js";
// @ts-expect-error -- plain .mjs build script without type declarations
import { RUNNER_MODULES, RUNNER_SOURCE_PATH, generateRunnerSourceFile } from "../scripts/bundle-runner.mjs";

const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(ENGINE_ROOT, "../..");

function listSources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listSources(full));
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry)) out.push(full);
  }
  return out;
}

function offending(files: string[], pattern: RegExp): string[] {
  return files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => relative(REPO_ROOT, f));
}

describe("source safety scan", () => {
  const scanned = ["packages/engine/src", "packages/mcp-server/src", "apps/web/src"].flatMap((d) => listSources(join(REPO_ROOT, d)));

  it("finds the engine sources", () => {
    expect(scanned.some((f) => f.endsWith("runner.ts"))).toBe(true);
  });

  it("contains no eval( or new Function( calls", () => {
    expect(offending(scanned, /\beval\s*\(/)).toEqual([]);
    expect(offending(scanned, /\bnew\s+Function\s*\(/)).toEqual([]);
  });

  it("keeps the runner and operators free of network, file system, and timer side effects", () => {
    const runnerFiles = (RUNNER_MODULES as string[]).map((m) => join(ENGINE_ROOT, "src", m));
    const forbidden = [/\bfetch\s*\(/, /node:fs/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bDate\.now\b/, /\bnew Date\b/, /\bMath\.random\b/, /\bperformance\b/];
    for (const pattern of forbidden) {
      expect(offending(runnerFiles, pattern), String(pattern)).toEqual([]);
      expect(pattern.test(RUNNER_SOURCE), "RUNNER_SOURCE " + String(pattern)).toBe(false);
    }
    expect(/\bimport\b|\bexport\b/.test(RUNNER_SOURCE)).toBe(false);
  });
});

describe("RUNNER_SOURCE drift guard", () => {
  it("matches a fresh bundle of the runner modules", () => {
    const committed = readFileSync(join(ENGINE_ROOT, RUNNER_SOURCE_PATH as string), "utf8").replace(/\r\n?/g, "\n");
    expect(committed).toBe((generateRunnerSourceFile as () => string)());
  });
});
