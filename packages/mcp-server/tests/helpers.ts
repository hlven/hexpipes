// Shared fixtures: the bundled presets and parameter variants to run them with.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { deserializePipe } from "@hexpipes/engine";
import type { ParamNode, PipeGraph, RuntimeParams } from "@hexpipes/engine";

export const PACKAGE_DIR = fileURLToPath(new URL("../", import.meta.url));
export const REPO_ROOT = join(PACKAGE_DIR, "..", "..");
export const PIPES_DIR = join(PACKAGE_DIR, "pipes");
export const SERVER_ENTRY = join(PACKAGE_DIR, "dist", "index.js");

export const PRESET_IDS = [
  "cve-advisory-digest",
  "github-issue-triage",
  "hn-signal-alchemist",
  "incident-log-autopsy",
] as const;

export function loadPresetFile(id: string): PipeGraph {
  const parsed = deserializePipe(readFileSync(join(PIPES_DIR, id + ".hexpipe.json"), "utf8"));
  if (!parsed.ok) throw new Error(id + ": " + parsed.error.message);
  return parsed.graph;
}

export function loadAllPresets(): PipeGraph[] {
  return readdirSync(PIPES_DIR)
    .filter((f) => f.endsWith(".hexpipe.json"))
    .sort()
    .map((f) => loadPresetFile(f.slice(0, -".hexpipe.json".length)));
}

export function paramNodesOf(graph: PipeGraph): ParamNode[] {
  return graph.nodes.filter((n): n is ParamNode => n.kind === "param");
}

/**
 * Defaults (`{}`), then one variant per alternative value of each param:
 * every enum value, a few numbers around the default, or other strings.
 */
export function paramVariants(graph: PipeGraph): RuntimeParams[] {
  const variants: RuntimeParams[] = [{}];
  for (const p of paramNodesOf(graph)) {
    const { name, type } = p.config;
    let values: (string | number | boolean)[];
    if (p.config.enum) values = p.config.enum;
    else if (type === "number") {
      const d = p.config.default as number;
      values = [0, Math.floor(d / 2), d + 1, d * 2];
    } else if (type === "string") values = ["", "Show HN", "zzz-no-match"];
    else values = [!(p.config.default as boolean)];
    for (const value of values) variants.push({ [name]: value });
  }
  return variants;
}

/** A value of the wrong JSON type for the param, used to provoke PARAM_TYPE_MISMATCH. */
export function wrongTypeValue(p: ParamNode): string | number | boolean {
  return p.config.type === "string" ? 42 : "not-a-" + p.config.type;
}
