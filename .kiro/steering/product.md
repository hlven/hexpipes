---
inclusion: always
---

# HEXPIPES — Product Vision & Resurrection Mandate

HEXPIPES resurrects **Yahoo! Pipes (2007–2015)** for the 2026 AI agent era:
**"Wire a deterministic dataflow pipe in your browser, inspect every record flowing through every wire, and compile it in one click into a standalone MCP server + Kiro Power that `kiro-cli` invokes live."**

## Problem Solved
Modern AI agents burn thousands of tokens and hallucinate when asked to filter, deduplicate, join, rank, and aggregate raw JSON/RSS/API payloads inside LLM context. Developers need deterministic, zero-hallucination, auditable MCP tools — without spending two hours writing boilerplate stdio MCP servers for every recurring triage workflow.

## Core User Loop
1. **Load or Wire**: Pick a rich bundled preset (GitHub Issue Triage, CVE Advisory Digest, HN Signal Alchemist, Incident Log Autopsy) or import local JSON / fetch live public JSON (e.g., HN Algolia API).
2. **Patch & X-Ray**: Drag nodes, snap copper conduits, tweak filter predicates or live parameters (`Param` nodes), and click any node or wire to inspect exact `IN -> OUT` payloads, dropped record counts, and microsecond latency.
3. **Compile & Invoke in Kiro**: Export a self-contained runnable TypeScript/ESM MCP Server + auto-derived JSON Schema (from `Param` nodes) + `.kiro/settings/mcp.json` snippet + Kiro Power bundle (`POWER.md` + `mcp.json`), and call the exact same pipe live from `kiro-cli` with guaranteed deterministic output parity.

## Non-Goals (Scope Discipline)
- No arbitrary `eval()` / `new Function()` execution. Every operator is pure, structured, and safe.
- No authentication walls, SaaS accounts, or mandatory backend servers — the Studio runs 100% client-side and loads instantly on static hosting.
- No bloated 50-node catalog — 9 surgical, composable, deterministic operators cover real triage/digest/ETL workflows completely.
