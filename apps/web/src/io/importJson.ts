// Pure import helpers: local JSON records and .hexpipe.json pipes.
import { deserializePipe, importYahooPipe, isYahooPipeJson, validateGraph } from '@hexpipes/engine';
import type { PipeGraph, Record, ValidationError, YahooImportReport } from '@hexpipes/engine';
import { frameTwoRows, legacyWorkingJson } from './yahoo';

export type ExtractResult = { ok: true; records: Record[]; from: string } | { ok: false; message: string };

function isPlainObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRecordArray(value: unknown): value is Record[] {
  return Array.isArray(value) && value.every(isPlainObject);
}

/**
 * Accepts an array of objects, or an object with exactly one array-of-objects
 * property. Any other shape is an error that names the file.
 */
export function extractRecords(text: string, fileName: string): ExtractResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: fileName + ' is not valid JSON: ' + reason };
  }
  if (isRecordArray(parsed)) return { ok: true, records: parsed, from: fileName };
  if (isPlainObject(parsed)) {
    const keys = Object.keys(parsed).filter((key) => isRecordArray(parsed[key]));
    if (keys.length === 1) {
      const key = keys[0] as string;
      return { ok: true, records: parsed[key] as Record[], from: fileName + ' → ' + key };
    }
    if (keys.length > 1) {
      return {
        ok: false,
        message: fileName + ' has more than one array of objects (' + keys.join(', ') + '). Keep exactly one.',
      };
    }
  }
  return { ok: false, message: fileName + ' contains no array of objects.' };
}

export type ImportPipeResult =
  | {
      ok: true;
      graph: PipeGraph;
      errors: ValidationError[];
      /** Set when the file was a Yahoo! Pipes export resurrected through the engine importer. */
      yahoo?: { report: YahooImportReport; legacyJson: string };
    }
  | { ok: false; message: string };

export type ImportPipeOptions = {
  /** Records for legacy Yahoo! `fetch` modules, whose URLs the browser cannot reach. */
  seedRecords?: Record[];
};

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** True when the text is a Yahoo! Pipes export: a `PIPE.working` envelope or a bare `{ modules, wires }` graph. */
export function looksLikeYahooPipe(text: string): boolean {
  const parsed = parseJson(text);
  return parsed.ok && isYahooPipeJson(parsed.value);
}

/** Resurrects a Yahoo! Pipes export as a framed PipeGraph. */
export function importYahooText(text: string, fileName: string, options: ImportPipeOptions = {}): ImportPipeResult {
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, message: fileName + ' is not valid JSON.' };
  const result = importYahooPipe(parsed.value, options.seedRecords ? { seedRecords: options.seedRecords } : {});
  if (!result.ok) return { ok: false, message: fileName + ': ' + result.error.message };
  const graph = frameTwoRows(result.graph);
  return {
    ok: true,
    graph,
    errors: validateGraph(graph),
    yahoo: { report: result.report, legacyJson: legacyWorkingJson(parsed.value) },
  };
}

/**
 * Loads a .hexpipe.json through the serializer, then reports validator errors.
 * A Yahoo! Pipes export is detected and resurrected instead.
 */
export function importPipeText(text: string, fileName: string, options: ImportPipeOptions = {}): ImportPipeResult {
  if (looksLikeYahooPipe(text)) return importYahooText(text, fileName, options);
  const parsed = deserializePipe(text);
  if (!parsed.ok) return { ok: false, message: fileName + ': ' + parsed.error.message };
  const graph = parsed.graph;
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { ok: false, message: fileName + ': a pipe needs nodes[] and edges[] arrays.' };
  }
  return { ok: true, graph, errors: validateGraph(graph) };
}

/** True when the file name or contents look like a pipe (native or Yahoo!) rather than raw records. */
export function looksLikePipe(text: string, fileName: string): boolean {
  if (fileName.endsWith('.hexpipe.json')) return true;
  const parsed = parseJson(text);
  if (!parsed.ok) return false;
  const value = parsed.value;
  if (isYahooPipeJson(value)) return true;
  return isPlainObject(value) && value.version !== undefined && Array.isArray(value.nodes) && Array.isArray(value.edges);
}