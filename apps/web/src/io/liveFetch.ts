// Live HN Algolia fetch, straight from the browser. No backend.
import type { Record } from '@hexpipes/engine';

export const HN_ALGOLIA_URL = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50';
export const LIVE_FETCH_TIMEOUT_MS = 10_000;

export type LiveFetchResult = { ok: true; records: Record[] } | { ok: false; message: string };

type FetchLike = (input: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

function isPlainObject(value: unknown): value is Record {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Fetches front-page stories and returns the `hits` array as records.
 * The whole exchange (headers and body) races a hard deadline: the request is
 * aborted at `timeoutMs`, and the deadline promise rejects at the same moment,
 * so a transport that ignores the abort signal still cannot hang the toggle.
 * Never throws.
 */
export async function fetchHnHits(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs: number = LIVE_FETCH_TIMEOUT_MS,
): Promise<LiveFetchResult> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error('deadline'));
    }, timeoutMs);
  });
  const exchange = (async (): Promise<LiveFetchResult> => {
    const response = await fetchImpl(HN_ALGOLIA_URL, { signal: controller.signal });
    if (!response.ok) return { ok: false, message: 'HN Algolia returned HTTP ' + response.status };
    const body = await response.json();
    const hits = isPlainObject(body) ? body.hits : undefined;
    if (!Array.isArray(hits) || !hits.every(isPlainObject)) {
      return { ok: false, message: 'HN Algolia response has no hits array' };
    }
    return { ok: true, records: hits };
  })();
  // The losing promise must not surface as an unhandled rejection.
  exchange.catch(() => undefined);
  try {
    return await Promise.race([exchange, deadline]);
  } catch (error) {
    if (timedOut || controller.signal.aborted) {
      return { ok: false, message: 'HN Algolia fetch timed out after ' + String(timeoutMs / 1000) + ' s' };
    }
    return { ok: false, message: 'HN Algolia fetch failed: ' + (error instanceof Error ? error.message : String(error)) };
  } finally {
    clearTimeout(timer);
  }
}
