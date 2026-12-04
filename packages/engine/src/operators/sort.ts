import type { Json, Record, RecordStream, SortNode } from "../types.js";
import { cmp } from "../json.js";
import { getFieldPath } from "../paths.js";

/**
 * Stable sort by `field` and `direction` using the engine's total order
 * (`cmp`). Missing values (undefined or null) go last in both directions.
 * Truncates to `limit` when set.
 */
export function sortRecords(records: RecordStream, config: SortNode["config"]): RecordStream {
  const sign = config.direction === "desc" ? -1 : 1;
  const decorated = records.map((record, index) => ({ record, index, key: getFieldPath(record, config.field) }));
  decorated.sort((a, b) => {
    const aMissing = a.key === undefined || a.key === null;
    const bMissing = b.key === undefined || b.key === null;
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return a.index - b.index;
      return aMissing ? 1 : -1;
    }
    const order = sign * cmp(a.key as Json, b.key as Json);
    return order !== 0 ? order : a.index - b.index;
  });
  const sorted = decorated.map((entry) => entry.record as Record);
  if (config.limit === undefined) return sorted;
  if (config.slice === "tail") {
    return config.limit === 0 ? [] : sorted.slice(-config.limit);
  }
  return sorted.slice(0, config.limit);
}
