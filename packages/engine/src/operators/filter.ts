import type { FilterNode, RecordStream } from "../types.js";
import { RegexCache, evaluatePredicate } from "../predicate.js";

/** Records, in input order, that pass the predicates under the combinator. */
export function filterRecords(
  records: RecordStream,
  config: FilterNode["config"],
  regexCache: RegexCache = new RegexCache(),
): RecordStream {
  const { predicates } = config;
  return records.filter((record) =>
    config.combinator === "and"
      ? predicates.every((p) => evaluatePredicate(record, p, regexCache))
      : predicates.some((p) => evaluatePredicate(record, p, regexCache)),
  );
}
