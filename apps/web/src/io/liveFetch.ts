// Live HN Algolia and GitHub Issues fetch, straight from the browser. No backend.
import {
  deriveGithubIssuePriority,
  githubIssuesApiUrl,
  isValidGithubRepo,
  normalizeGithubIssue,
} from '@hexpipes/engine';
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

// ───────────────────────── Live GitHub issues ─────────────────────────

export const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const GITHUB_QUICK_REPOS = ['vitejs/vite', 'facebook/react', 'modelcontextprotocol/servers'] as const;

export type GitHubFetchResult =
  | { ok: true; records: Record[]; repo: string; cached: boolean; fetchedAt: number }
  | { ok: false; message: string; aborted?: boolean };

type GitHubResponse = { ok: boolean; status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } };
type GitHubFetchLike = (input: string, init?: { signal?: AbortSignal; headers?: { [name: string]: string } }) => Promise<GitHubResponse>;

export type GitHubFetchOptions = {
  fetchImpl?: GitHubFetchLike;
  timeoutMs?: number;
  /** Aborts the request when the caller no longer wants the answer. */
  signal?: AbortSignal;
  /** Skip the session cache and hit the API. */
  refresh?: boolean;
  now?: () => number;
};

// Unauthenticated GitHub allows 60 requests an hour per IP, so a repo is fetched once per session.
const githubCache = new Map<string, { records: Record[]; fetchedAt: number }>();

export function clearGitHubCache(): void {
  githubCache.clear();
}

export function githubIssuesUrl(repo: string): string {
  return githubIssuesApiUrl(repo);
}

/**
 * Deterministic 1-5 priority from labels and discussion volume (shared with @hexpipes/engine).
 */
export function derivePriority(labels: readonly string[], comments: number): number {
  return deriveGithubIssuePriority(labels, comments);
}

/** Maps one GitHub REST issue onto the github-issue-triage record schema (shared with @hexpipes/engine). */
export function normalizeGitHubIssue(item: Record, repo: string): Record {
  return normalizeGithubIssue(item, repo);
}

/**
 * Fetches recent issues (pull requests removed) for `owner/repo` from the public
 * GitHub REST API and normalizes them for the GitHub triage pipe. Results are
 * cached for the session. Never throws; on any failure the caller keeps its records.
 */
export async function fetchGitHubIssues(repoSlug: string, options: GitHubFetchOptions = {}): Promise<GitHubFetchResult> {
  const repo = repoSlug.trim();
  if (!isValidGithubRepo(repo)) {
    return { ok: false, message: 'Enter a repository as owner/repo, for example vitejs/vite' };
  }
  const outer = options.signal;
  if (outer?.aborted) return { ok: false, message: 'Fetch cancelled', aborted: true };
  const key = repo.toLowerCase();
  const hit = options.refresh ? undefined : githubCache.get(key);
  if (hit) return { ok: true, records: hit.records, repo, cached: true, fetchedAt: hit.fetchedAt };

  const fetchImpl: GitHubFetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? LIVE_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  let rejectAbort: ((reason: Error) => void) | null = null;
  const abortedRace = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onOuterAbort = () => {
    controller.abort();
    rejectAbort?.(new Error('aborted'));
  };
  if (outer) {
    outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error('deadline'));
    }, timeoutMs);
  });
  const exchange = (async (): Promise<GitHubFetchResult> => {
    const response = await fetchImpl(githubIssuesUrl(repo), {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (response.status === 403 || response.status === 429) {
      const reset = Number(response.headers?.get('x-ratelimit-reset') ?? '');
      const when = Number.isFinite(reset) && reset > 0 ? ' Try again after ' + new Date(reset * 1000).toLocaleTimeString() + '.' : ' Try again in a few minutes.';
      return { ok: false, message: 'GitHub rate limit reached (HTTP ' + response.status + ', 60 unauthenticated requests per hour).' + when };
    }
    if (response.status === 404) return { ok: false, message: 'GitHub has no public repository ' + repo };
    if (!response.ok) return { ok: false, message: 'GitHub returned HTTP ' + response.status + ' for ' + repo };
    const body = await response.json();
    if (!Array.isArray(body)) return { ok: false, message: 'GitHub response for ' + repo + ' is not an issue list' };
    const issues = body.filter(isPlainObject).filter((item) => !('pull_request' in item && item.pull_request));
    return { ok: true, records: issues.map((item) => normalizeGitHubIssue(item, repo)), repo, cached: false, fetchedAt: (options.now ?? Date.now)() };
  })();
  exchange.catch(() => undefined);
  abortedRace.catch(() => undefined);
  try {
    const result = await Promise.race([exchange, deadline, abortedRace]);
    if (outer?.aborted) return { ok: false, message: 'Fetch cancelled', aborted: true };
    if (result.ok) githubCache.set(key, { records: result.records, fetchedAt: result.fetchedAt });
    return result;
  } catch (error) {
    if (timedOut) return { ok: false, message: 'GitHub fetch timed out after ' + String(timeoutMs / 1000) + ' s' };
    if (outer?.aborted) return { ok: false, message: 'Fetch cancelled', aborted: true };
    return { ok: false, message: 'GitHub fetch failed: ' + (error instanceof Error ? error.message : String(error)) + '. Check your connection.' };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
}
