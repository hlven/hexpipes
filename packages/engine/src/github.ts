// Shared GitHub issue validation and record normalization used by both the
// Studio live preview and the compiled standalone MCP server's live refresh.
// Pure and side-effect free: no fetch, no timers, no Node built-ins.
import type { Record as PipeRecord } from "./types.js";
import { isPlainObject } from "./json.js";

export const DEFAULT_GITHUB_LIVE_LIMIT = 30;
export const MAX_GITHUB_LIVE_LIMIT = 100;

const REPO_SEGMENT = /^[A-Za-z0-9_.-]+$/;

/**
 * Validates a literal `owner/repo` string: exactly two path segments matching
 * `[A-Za-z0-9_.-]+`, neither `.` nor `..`, with no leading or trailing spaces.
 */
export function isValidGithubRepo(repo: unknown): repo is string {
  if (typeof repo !== "string") return false;
  const parts = repo.split("/");
  if (parts.length !== 2) return false;
  const [owner, name] = parts as [string, string];
  if (!REPO_SEGMENT.test(owner) || !REPO_SEGMENT.test(name)) return false;
  return owner !== "." && owner !== ".." && name !== "." && name !== "..";
}

/** Fixed HTTPS GitHub REST URL for the first page of latest open issues. */
export function githubIssuesApiUrl(repo: string): string {
  if (!isValidGithubRepo(repo)) {
    throw new Error("Invalid GitHub repository slug: " + String(repo));
  }
  const [owner, name] = repo.split("/") as [string, string];
  return (
    "https://api.github.com/repos/" +
    encodeURIComponent(owner) +
    "/" +
    encodeURIComponent(name) +
    "/issues?state=open&sort=updated&direction=desc&per_page=100"
  );
}

const TIER_5 = ["critical", "blocker", "p0", "sev1", "sev-1", "severity: critical", "urgent"];
const TIER_4 = ["security", "vulnerability", "regression", "crash", "p1", "severity: high", "high priority"];
const TIER_3 = ["bug", "defect", "performance", "perf"];
const TIER_2 = ["feature", "enhancement", "feat"];

const CANONICAL_TAG_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ["bug", /\b(bug|defect|regression|crash)\b|^p[0-5][-: ]|type:\s*bug/i],
  ["security", /\b(security|vuln|vulnerability|cve)\b/i],
  ["perf", /\b(perf|performance)\b/i],
  ["feature", /\b(feat|feature|enhancement)\b/i],
];

/**
 * Deterministic 1-5 priority from labels and discussion volume: the strongest
 * label tier sets the base, and a busy thread (8+ comments) adds one, capped at 5.
 */
export function deriveGithubIssuePriority(labels: readonly string[], comments: number): number {
  const has = (words: readonly string[]) => labels.some((l) => words.some((w) => l.includes(w)));
  const base = has(TIER_5) ? 5 : has(TIER_4) ? 4 : has(TIER_3) ? 3 : has(TIER_2) ? 2 : 1;
  return Math.min(5, base + (comments >= 8 ? 1 : 0));
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Projects one GitHub REST issue onto the github-issue-triage record schema. */
export function normalizeGithubIssue(item: { [key: string]: unknown }, repo: string): PipeRecord {
  const rawLabels = Array.isArray(item.labels) ? item.labels : [];
  const baseLabels = rawLabels
    .map((l) => (typeof l === "string" ? l : isPlainObject(l) ? asString(l.name) : null))
    .filter((l): l is string => l !== null && l !== "")
    .map((l) => l.toLowerCase());
  const labelSet = new Set(baseLabels);
  for (const label of baseLabels) {
    for (const [canonical, pattern] of CANONICAL_TAG_RULES) {
      if (pattern.test(label)) labelSet.add(canonical);
    }
  }
  const labels = [...labelSet];
  const comments = asNumber(item.comments);
  const user = isPlainObject(item.user) ? asString(item.user.login) : null;
  const assignee = isPlainObject(item.assignee) ? asString(item.assignee.login) : null;
  const reactions = isPlainObject(item.reactions) ? asNumber(item.reactions.total_count) : 0;
  const author = user ?? "ghost";
  return {
    id: asNumber(item.id),
    number: asNumber(item.number),
    title: asString(item.title) ?? "",
    state: asString(item.state) ?? "open",
    labels,
    priority: deriveGithubIssuePriority(labels, comments),
    comments,
    reactions,
    user: { login: author },
    author,
    assignee,
    team: null,
    createdAt: asString(item.created_at) ?? "",
    updatedAt: asString(item.updated_at) ?? "",
    url: asString(item.html_url) ?? "",
    repo,
  };
}

/** Filters pull requests out of a GitHub REST issues array, normalizes, and applies limit. */
export function normalizeGithubIssuesResponse(
  body: unknown,
  repo: string,
  limit?: number,
): PipeRecord[] | null {
  if (!Array.isArray(body)) return null;
  const issues = body
    .filter(isPlainObject)
    .filter((item) => !("pull_request" in item && item.pull_request))
    .map((item) => normalizeGithubIssue(item, repo));
  if (limit === undefined) return issues;
  return issues.slice(0, Math.max(0, limit));
}
