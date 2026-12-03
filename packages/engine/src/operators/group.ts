import type { Aggregation, GroupNode, Json, Record, RecordStream } from "../types.js";
import { cmp, stableStringify } from "../json.js";
import { getFieldPath, setFieldPath } from "../paths.js";

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/**
 * count: records in the group. sum: total of numeric values (0 when none).
 * avg: mean of numeric values (null when none). min/max: smallest/largest
 * present non-null value by the engine order (null when none). first: value
 * on the first record (null when missing). collect: present values in order.
 * Results are never NaN or Infinity.
 */
function aggregateGroup(members: Record[], agg: Aggregation): Json {
  if (agg.kind === "count") return members.length;
  const field = agg.field as string;
  const values = members.map((record) => getFieldPath(record, field));
  switch (agg.kind) {
    case "sum":
    case "avg": {
      const numbers = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      const total = numbers.reduce((a, b) => a + b, 0);
      if (agg.kind === "sum") return finiteOrNull(total);
      return numbers.length === 0 ? null : finiteOrNull(total / numbers.length);
    }
    case "min":
    case "max": {
      let best: Json | null = null;
      for (const value of values) {
        if (value === undefined || value === null) continue;
        if (best === null) best = value;
        else if (agg.kind === "min" ? cmp(value, best) < 0 : cmp(value, best) > 0) best = value;
      }
      return best;
    }
    case "first": {
      const value = values[0];
      return value === undefined ? null : value;
    }
    case "collect":
      return values.filter((v): v is Json => v !== undefined);
    default:
      return null;
  }
}

/**
 * One record per distinct key at `by` (missing keys group as null), in order
 * of first appearance. Each record holds the key at the `by` path plus every
 * aggregation at its `as` path.
 */
export function groupRecords(records: RecordStream, config: GroupNode["config"]): RecordStream {
  const groups = new Map<string, { key: Json; members: Record[] }>();
  for (const record of records) {
    const raw = getFieldPath(record, config.by);
    const key: Json = raw === undefined ? null : raw;
    const id = stableStringify(key);
    const group = groups.get(id);
    if (group) group.members.push(record);
    else groups.set(id, { key, members: [record] });
  }
  const out: RecordStream = [];
  for (const { key, members } of groups.values()) {
    let row = setFieldPath({}, config.by, key);
    for (const agg of config.aggregations) row = setFieldPath(row, agg.as, aggregateGroup(members, agg));
    out.push(row);
  }
  return out;
}
