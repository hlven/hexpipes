// Bundled presets. The Studio reads the same .hexpipe.json files the workspace
// MCP server serves, so the two cannot drift.
import { deserializePipe } from '@hexpipes/engine';
import type { PipeGraph, Record } from '@hexpipes/engine';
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
 * Studio display layouts. The shared files lay every pipe out in one long row,
 * which only fits a 1440px screen at about 50% zoom. The Studio wraps each
 * pipe into two rows instead: the first stages on top, the rest underneath,
 * joined by one return conduit routed through the gap between the rows.
 *
 * Spacing rules: 60px between modules joined by a count wire, and a wider gap
 * where a parameter wire lands, so its `name = value` pill sits clear of both
 * modules. Positions never affect execution output.
 */
const STUDIO_LAYOUTS: { [presetId: string]: { [nodeId: string]: { x: number; y: number } } } = {
  'github-issue-triage': {
    label: { x: 0, y: -60 },
    'min-priority': { x: 0, y: 70 },
    issues: { x: 0, y: 200 },
    'open-labeled': { x: 370, y: 200 },
    'latest-sync': { x: 650, y: 200 },
    'triage-card': { x: 0, y: 414 },
    rank: { x: 280, y: 414 },
    'triage-report': { x: 560, y: 414 },
  },
  'cve-advisory-digest': {
    'nvd-feed': { x: 0, y: 130 },
    'vendor-feed': { x: 0, y: 260 },
    'merge-feeds': { x: 280, y: 195 },
    'one-per-cve': { x: 560, y: 195 },
    'min-cvss': { x: 560, y: 40 },
    actionable: { x: 900, y: 195 },
    'digest-line': { x: 0, y: 460 },
    'by-cvss': { x: 280, y: 460 },
    digest: { x: 560, y: 460 },
  },
  'hn-signal-alchemist': {
    'min-points': { x: 0, y: -60 },
    'exclude-keyword': { x: 0, y: 70 },
    'hn-stories': { x: 0, y: 200 },
    'signal-gate': { x: 440, y: 200 },
    engagement: { x: 720, y: 200 },
    'top-signal': { x: 0, y: 414 },
    'front-page': { x: 280, y: 414 },
  },
  'incident-log-autopsy': {
    'min-status': { x: 0, y: 70 },
    'request-logs': { x: 0, y: 200 },
    'prod-failures': { x: 370, y: 200 },
    'by-service': { x: 650, y: 200 },
    'worst-first': { x: 0, y: 414 },
    autopsy: { x: 280, y: 414 },
  },
};

/** Fallback for a node the layout table does not know: widen the shared file's columns. */
const COLUMN_SPREAD = 285 / 260;

function studioLayout(graph: PipeGraph): PipeGraph {
  const layout = STUDIO_LAYOUTS[graph.id] ?? {};
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const placed = layout[n.id];
      if (placed) return { ...n, position: { ...placed } };
      return n.position ? { ...n, position: { x: Math.round(n.position.x * COLUMN_SPREAD), y: n.position.y } } : n;
    }),
  };
}

function load(entry: { label: string; text: string; file: string }): Preset {
  const parsed = deserializePipe(entry.text);
  if (!parsed.ok) throw new Error('Bundled preset ' + entry.file + ' failed to load: ' + parsed.error.message);
  return { id: parsed.graph.id, label: entry.label, graph: studioLayout(parsed.graph) };
}

/** The four presets in fixed order, GitHub Issue Triage first. */
export const PRESETS: readonly Preset[] = SOURCES.map(load);

export const DEFAULT_PRESET_ID = 'github-issue-triage';

/** The GitHub triage preset: its source node can be replaced with a live repository's issues. */
export const GITHUB_PRESET_ID = 'github-issue-triage';

/** The live-fetch preset: its source node can be refreshed from HN Algolia. */
export const HN_PRESET_ID = 'hn-signal-alchemist';

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/**
 * The HN preset's bundled sample stories. Resurrected Yahoo! `fetch` modules
 * point at 2008 feed URLs the browser cannot reach, so they start with these.
 */
export function hnSampleRecords(): Record[] {
  const source = findPreset(HN_PRESET_ID)?.graph.nodes.find((n) => n.kind === 'source');
  return source?.kind === 'source' ? structuredClone(source.config.records) : [];
}

/** A fresh deep copy so edits never touch the bundled preset. */
export function clonePresetGraph(id: string): PipeGraph {
  const preset = findPreset(id);
  if (!preset) throw new Error('Unknown preset: ' + id);
  return structuredClone(preset.graph);
}
