// Bundled presets. The Studio reads the same .hexpipe.json files the workspace
// MCP server serves, so the two cannot drift.
import { deserializePipe } from '@hexpipes/engine';
import type { PipeGraph } from '@hexpipes/engine';
import githubIssueTriage from '../../../packages/mcp-server/pipes/github-issue-triage.hexpipe.json?raw';
import cveAdvisoryDigest from '../../../packages/mcp-server/pipes/cve-advisory-digest.hexpipe.json?raw';
import hnSignalAlchemist from '../../../packages/mcp-server/pipes/hn-signal-alchemist.hexpipe.json?raw';
import incidentLogAutopsy from '../../../packages/mcp-server/pipes/incident-log-autopsy.hexpipe.json?raw';

export type Preset = {
  id: string;
  /** Short pill label. */
  label: string;
  graph: PipeGraph;
};

const SOURCES: { label: string; text: string; file: string }[] = [
  { label: 'GitHub triage', text: githubIssueTriage, file: 'github-issue-triage.hexpipe.json' },
  { label: 'CVE digest', text: cveAdvisoryDigest, file: 'cve-advisory-digest.hexpipe.json' },
  { label: 'HN signal', text: hnSignalAlchemist, file: 'hn-signal-alchemist.hexpipe.json' },
  { label: 'Incident autopsy', text: incidentLogAutopsy, file: 'incident-log-autopsy.hexpipe.json' },
];

/**
 * The shared files space columns 260px apart, which leaves 40px between
 * 220px modules: too tight for a wire and its count pill. The Studio widens
 * the columns slightly. Positions never affect execution output.
 */
const COLUMN_SPREAD = 285 / 260;

function spreadColumns(graph: PipeGraph): PipeGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.position ? { ...n, position: { x: Math.round(n.position.x * COLUMN_SPREAD), y: n.position.y } } : n)),
  };
}

function load(entry: { label: string; text: string; file: string }): Preset {
  const parsed = deserializePipe(entry.text);
  if (!parsed.ok) throw new Error('Bundled preset ' + entry.file + ' failed to load: ' + parsed.error.message);
  return { id: parsed.graph.id, label: entry.label, graph: spreadColumns(parsed.graph) };
}

/** The four presets in fixed order, GitHub Issue Triage first. */
export const PRESETS: readonly Preset[] = SOURCES.map(load);

export const DEFAULT_PRESET_ID = 'github-issue-triage';

/** The live-fetch preset: its source node can be refreshed from HN Algolia. */
export const HN_PRESET_ID = 'hn-signal-alchemist';

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** A fresh deep copy so edits never touch the bundled preset. */
export function clonePresetGraph(id: string): PipeGraph {
  const preset = findPreset(id);
  if (!preset) throw new Error('Unknown preset: ' + id);
  return structuredClone(preset.graph);
}
