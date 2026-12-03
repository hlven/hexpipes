import type { Json, OutputNode, RecordStream } from "../types.js";
import { assignKey } from "../json.js";

/** `records` shape returns the stream; `summary` returns `{ summary: { name, count, ...metadata }, records }`. */
export function buildOutput(records: RecordStream, config: OutputNode["config"]): Json {
  if (config.shape === "records") return records;
  const summary: { [key: string]: Json } = { name: config.name, count: records.length };
  const metadata = config.metadata ?? {};
  for (const key of Object.keys(metadata)) assignKey(summary, key, metadata[key] as Json);
  return { summary, records };
}
