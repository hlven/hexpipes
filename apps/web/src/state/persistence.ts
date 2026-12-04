// Versioned localStorage draft persistence for the Studio workspace.
// Saves only the active graph, params, preset identity, and optional Yahoo!
// resurrection report (never credentials). Restores before autosave attaches.
import { deserializePipe } from '@hexpipes/engine';
import type { ParamValue, PipeGraph, RuntimeParams } from '@hexpipes/engine';
import type { Resurrection } from '../io/yahoo';

export const DRAFT_STORAGE_KEY = 'hexpipes:draft:v1';
const MAX_DRAFT_CHARS = 512 * 1024;

export type SavedStudioDraft = {
  version: 1;
  presetId: string | null;
  graph: PipeGraph;
  params: RuntimeParams;
  resurrection: Resurrection | null;
};

export type SaveDraftResult = { ok: true } | { ok: false; message: string };

function isObj(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isParamValue(value: unknown): value is ParamValue {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

function parseParams(raw: unknown): RuntimeParams {
  if (!isObj(raw)) return {};
  const out: RuntimeParams = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (isParamValue(value)) out[key] = value;
  }
  return out;
}

function parseResurrection(raw: unknown, graphId: string): Resurrection | null {
  if (!isObj(raw)) return null;
  if (typeof raw.fileName !== 'string' || typeof raw.legacyJson !== 'string' || raw.graphId !== graphId) return null;
  if (!isObj(raw.report)) return null;
  const r = raw.report;
  const format = r.format === 'pipe-info' || r.format === 'working' || r.format === null ? r.format : null;
  if (!Array.isArray(r.sourceUrls) || !Array.isArray(r.warnings) || !Array.isArray(r.skippedModules) || !isObj(r.nodeIdMap)) {
    return null;
  }
  const nodeIdMap: { [k: string]: string } = {};
  for (const [k, v] of Object.entries(r.nodeIdMap)) {
    if (typeof v === 'string') Object.defineProperty(nodeIdMap, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return {
    fileName: raw.fileName,
    graphId,
    legacyJson: raw.legacyJson,
    report: {
      format,
      sourceUrls: r.sourceUrls.filter((x): x is string => typeof x === 'string'),
      warnings: r.warnings.filter((x): x is string => typeof x === 'string'),
      skippedModules: r.skippedModules.filter((x): x is string => typeof x === 'string'),
      nodeIdMap,
    },
  };
}

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Reads and validates the saved Studio draft. Returns null on missing, blocked, or corrupt data. */
export function loadStudioDraft(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): SavedStudioDraft | null {
  const store = getStorage(storage);
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(DRAFT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw || raw.length > MAX_DRAFT_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(parsed) || parsed.version !== 1 || !isObj(parsed.graph)) return null;
  let graphText: string;
  try {
    graphText = JSON.stringify(parsed.graph);
  } catch {
    return null;
  }
  const graphResult = deserializePipe(graphText);
  if (!graphResult.ok) return null;
  const graph = graphResult.graph;
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return null;
  const presetId = typeof parsed.presetId === 'string' ? parsed.presetId : null;
  const params = parseParams(parsed.params);
  const resurrection = parseResurrection(parsed.resurrection, graph.id);
  return { version: 1, presetId, graph, params, resurrection };
}

/** Persists the current Studio draft. Never throws; reports quota or storage errors cleanly. */
export function saveStudioDraft(
  draft: Omit<SavedStudioDraft, 'version'>,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): SaveDraftResult {
  const store = getStorage(storage);
  if (!store) return { ok: false, message: 'Browser storage is unavailable; edits will not persist across reload.' };
  const payload: SavedStudioDraft = { version: 1, ...draft };
  let text: string;
  try {
    text = JSON.stringify(payload);
  } catch {
    return { ok: false, message: 'Could not serialize the workspace draft for browser storage.' };
  }
  if (text.length > MAX_DRAFT_CHARS) {
    return { ok: false, message: 'Workspace draft is too large for browser storage (over 512 KB); export .hexpipe.json to save it.' };
  }
  try {
    store.setItem(DRAFT_STORAGE_KEY, text);
    return { ok: true };
  } catch {
    return { ok: false, message: 'Browser storage is full or blocked; export .hexpipe.json to keep changes across reload.' };
  }
}

export function clearStudioDraft(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore blocked storage on clear.
  }
}
