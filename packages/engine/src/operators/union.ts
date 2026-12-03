import type { RecordStream } from "../types.js";
import { compareStrings } from "../json.js";

/** Concatenates incoming streams ordered by ascending incoming edge id. */
export function unionRecords(inputs: { edgeId: string; records: RecordStream }[]): RecordStream {
  const ordered = inputs.slice().sort((a, b) => compareStrings(a.edgeId, b.edgeId));
  const out: RecordStream = [];
  for (const input of ordered) for (const record of input.records) out.push(record);
  return out;
}
