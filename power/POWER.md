---
name: "hexpipes"
displayName: "HEXPIPES Dataflow & MCP Compiler"
description: "Run deterministic dataflow pipes (filter, dedupe, transform, sort, group, union) over JSON records and compile any pipe into a zero-dependency standalone MCP server."
keywords: ["hexpipes", "pipes", "dataflow", "mcp-compiler", "triage", "etl"]
author: "HEXPIPES"
---

# HEXPIPES Dataflow & MCP Compiler

HEXPIPES brings Yahoo! Pipes back for AI agents. A pipe is a small, validated DAG of nine pure operators (`source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, `output`). The `@hexpipes/engine` runtime executes it deterministically: the same pipe and parameters always return the same records, with no `eval` and no network or file access during evaluation.

Use this Power when a task needs filtering, deduplication, ranking, or aggregation of JSON records. Run a pipe instead of reasoning over raw payloads in context: the output is exact and auditable, and it costs far fewer tokens.

## Setup

Build the workspace server once from the repository root:

```sh
npm install
npm run build
```

`mcp.json` in this Power starts `node packages/mcp-server/dist/index.js` over stdio, relative to the workspace root.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_pipes` | none | `pipes[]` with `id`, `name`, `description`, `paramNames`, sorted by `id` |
| `inspect_pipe` | `id` (string) | `nodes`, `edges`, topological `order`, and the derived MCP `inputSchema` |
| `run_pipe` | `id` (string), `params` (object of string / number / boolean, optional) | `output` and `nodeSummary` (`inCount`, `outCount`, `droppedCount` per node) |
| `validate_pipe` | exactly one of `id` (string) or `graph` (`.hexpipe.json` text or object) | `valid` and the structured `errors` (`code`, `message`, `nodeId`, `edgeId`, `cyclePath`) |
| `compile_pipe_to_mcp` | `id` (string) | `toolName`, `inputSchema`, and `files[]` (`path`, `contents`) of the export bundle |

Tool failures (unknown pipe id, a param of the wrong type or outside its `enum`, an invalid graph) return `isError: true` with a message. Unknown ids list the available ids. Ids containing `/`, `\` or `..` are rejected before any file is read.

### Choosing a tool

- Start with `list_pipes` to find a pipe, then `inspect_pipe` to read its parameters from `inputSchema`.
- Use `run_pipe` for answers. Pass only the parameter names in `inputSchema.properties`; omitted parameters use their defaults.
- Use `nodeSummary` to explain where records were dropped (for example, "the filter kept 16 of 36 issues").
- Use `validate_pipe` with `graph` before saving a hand-edited `.hexpipe.json` file. A cycle is reported as `Cycle detected: a -> b -> a`.
- Use `compile_pipe_to_mcp` when the user wants a pipe as its own MCP tool. See the `pipe-compiler` skill.

## Bundled presets

| Pipe id | What it does | Parameters |
| --- | --- | --- |
| `cve-advisory-digest` | Unions the NVD feed with vendor advisories, keeps one entry per `cveId`, drops disputed, rejected, and malformed entries, ranks by CVSS | `minCvss` (number, default `7`) |
| `github-issue-triage` | Keeps open, non-duplicate issues with a label and minimum priority, keeps the latest synced copy, ranks by triage score | `label` (`bug`, `docs`, `feature`, `performance`, `security`; default `bug`), `minPriority` (number, default `3`) |
| `hn-signal-alchemist` | Filters Hacker News link stories by points and an excluded keyword, computes an engagement score, returns the top 10 | `minPoints` (number, default `100`), `excludeKeyword` (string, default `hiring`) |
| `incident-log-autopsy` | Keeps production requests at or above a status code and groups them by service with counts, latency stats, endpoints, and error codes | `minStatus` (number, default `500`) |

## Example `kiro-cli` prompts

```sh
kiro-cli chat "Use hexpipes to list the available pipes and their parameters"
kiro-cli chat "Run the github-issue-triage pipe with label=security and minPriority=4, then summarize the top three issues"
kiro-cli chat "Run cve-advisory-digest with minCvss 9 and tell me which products need patching first"
kiro-cli chat "Run incident-log-autopsy with minStatus 400. Which service had the most incidents, and what was its max latency?"
kiro-cli chat "Run hn-signal-alchemist with minPoints 300 and show which node dropped the most stories"
kiro-cli chat "Compile hn-signal-alchemist into a standalone MCP server and register it in .kiro/settings/mcp.json"
```

## Determinism guarantees

- Nodes run in Kahn topological order with lexicographic tie-breaking on node id, so reordering `nodes[]` or `edges[]` never changes the output.
- Graphs with cycles are rejected before any node runs.
- Predicates are structured (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `not_contains`, `regex`, `in`, `exists`, `not_exists`). Regex patterns are compiled in a guarded constructor and capped at 256 characters.
- A compiled standalone server embeds the same runner source that `run_pipe` uses, so its `tools/call` output is identical to `run_pipe` output for the same parameters.
