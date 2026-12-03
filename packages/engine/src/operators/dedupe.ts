import type { DedupeNode, Record, RecordStream } from "../types.js";
import { stableStringify } from "../json.js";
import { getFieldPath } from "../paths.js";

/** Missing values form one distinct key, separate from a stored null. */
function dedupeKey(record: Record, field: string): string {
  const value = getFieldPath(record, field);
  return value === undefined ? "missing" : "value:" + stableStringify(value);
}

/**
 * One record per distinct value at `field`, keeping the first or last
 * occurrence, emitted in order of the kept records' input positions.
 */
export function dedupeRecords(records: RecordStream, config: DedupeNode["config"]): RecordStream {
  const kept = new Map<string, number>();
  records.forEach((record, index) => {
    const key = dedupeKey(record, config.field);
    if (config.keep === "last" || !kept.has(key)) kept.set(key, index);
  });
  const positions = [...kept.values()].sort((a, b) => a - b);
  return positions.map((index) => records[index] as Record);
}
