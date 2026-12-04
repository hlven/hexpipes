# HEXPIPES

**Yahoo! Pipes (2007–2015) resurrected as a browser-native visual dataflow studio and zero-dependency MCP server + Kiro Power compiler.**

**[Launch Live Studio](https://hlven.github.io/hexpipes/)** · **[Repository](https://github.com/hlven/hexpipes)** · **[MIT License](./LICENSE)**

Wire a deterministic JSON/feed pipeline in your browser, X-Ray every record flowing across every copper conduit, verify bit-for-bit browser-to-MCP parity in real time, and compile the graph in one click into a standalone Node ESM MCP server (`<pipe-id>-mcp.mjs`) + Kiro Power (`POWER.md`) that `kiro-cli` invokes live with zero `npm install`.

Built for **Kiroween 2026** — **Resurrection** category.

---

## Why HEXPIPES?

Yahoo! Pipes died in 2015, leaving developers without a lightweight, visual, local-first data-plumbing tool. In 2026, AI agents have the inverse problem: feeding raw JSON, issue trackers, CVE feeds, and error logs straight into LLM context burns thousands of tokens and invites silent hallucination on filtering, deduplication, and aggregation.

HEXPIPES bridges both worlds:
- **Authentic Yahoo! Pipes (2007–2015) JSON Resurrection**: Drop any legacy Yahoo! Pipes JSON export (`PIPE.working` envelope or `{ modules, wires }` with `fetch`, `textinput`, `numberinput`, `filter` `permit`/`block` + `terminal` parameter wiring, `uniq`, `sort`, `truncate`, `rename`, `union`, `_OUTPUT`) directly into `Import JSON` — or click **Resurrect 2008 Yahoo! Pipe** — to translate it into a live HEXPIPES graph, inspect the migration report alongside the original 2008 JSON, and compile it straight into a 2026 MCP server + Kiro Power.
- **Deterministic visual patchbay**: 9 pure, composable operators (`source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, `output`) with zero `eval` / `new Function`, color-coded role accent strips, and survival/drop telemetry bars.
- **Live real-world data connectors**: Pull live open issues from any public GitHub repository (`owner/repo` via `api.github.com`, automatically filtering pull requests and normalizing severity/labels) or live Hacker News front-page stories (`hn.algolia.com`), with session caching and instant bundled fallback.
- **Live X-Ray & Cycle Guard**: Click any module or conduit to inspect exact `IN → OUT` records, dropped counts, and microsecond latency. Dragging a cycle-forming wire immediately triggers Kahn/Tarjan cycle diagnostics with the exact closed loop path.
- **In-browser Live MCP Console & Payload Meter**: Run the compiled server's actual JSON-RPC 2.0 protocol handler (`initialize → notifications/initialized → tools/list → tools/call`) directly inside the browser with editable tool arguments and exact UTF-8 payload / estimated token savings (`Raw source → MCP output`).
- **Zero-dependency MCP compiler**: `Param` nodes automatically derive a strict JSON Schema `inputSchema` and emit a single-file Node ESM stdio MCP server (`<pipe-id>-mcp.mjs`) implementing JSON-RPC 2.0 over NDJSON using only Node built-ins (`node:readline`, `node:url`, `node:path`). Download one file and register it in `.kiro/settings/mcp.json` — zero `npm install`.
- **Verified bit-for-bit parity**: Browser preview, `@hexpipes/mcp-server`, and exported `<pipe-id>-mcp.mjs` execute the exact same pure runner source (`RUNNER_SOURCE`), verified live in the Studio via browser ESM Blob module import and proven across thousands of generated graphs by 11 `fast-check` property-based tests.

---

## Architecture

```mermaid
flowchart LR
  subgraph Engine["@hexpipes/engine (Single Isomorphic Pure TS Runtime)"]
    V["Validator + Kahn/Tarjan Cycle Guard"]
    R["Pure Runner (9 Operators, 12 Predicates, Zero eval)"]
    C["Zero-Dep MCP + Kiro Power Compiler"]
    V --> R --> C
  end

  subgraph Studio["apps/web (Obsidian Drafting Table Studio)"]
    Canvas["Patchbay Canvas + Live Packet Pulses"]
    XRay["X-Ray Inspector + Params Playground"]
    Parity["In-Browser ESM Blob Parity Verifier"]
    Export["Export .mjs / .hexpipe.json / .zip Bundle"]
  end

  subgraph Kiro["Kiro CLI 3.8 Integration"]
    MCP["@hexpipes/mcp-server (Official MCP SDK)"]
    Standalone["Exported <pipe-id>-mcp.mjs (Zero-Dep Node Stdio)"]
    Power["power/POWER.md + skills/pipe-compiler"]
  end

  Engine --> Studio
  Engine --> MCP
  C --> Standalone
  C --> Power
  MCP <-->|"list_pipes / inspect_pipe / run_pipe / validate_pipe / compile_pipe_to_mcp"| KiroCLI["kiro-cli"]
  Standalone <-->|"JSON-RPC 2.0 NDJSON stdio"| KiroCLI
```

---

## Included Presets

All four presets ship as shared canonical `.hexpipe.json` files loaded identically by both the Studio and `@hexpipes/mcp-server`, covering all **9 node kinds** and all **12 structured predicate operators**:

| Preset | Topology & Highlights | Runtime Params |
| --- | --- | --- |
| **GitHub Issue Triage** | 36 issues → Filter → Dedupe → Transform → Sort → Summary Output | `label` (enum), `minPriority` (number) |
| **CVE Advisory Digest** | 2 upstream feeds merged via **Union** → Dedupe → Filter → Transform → Sort | `minCvss` (number), `excludedVendor` (string) |
| **HN Signal Alchemist** | 32 stories + optional **Live HN Algolia API** toggle → Filter → Engagement Math → Top-N Sort | `minPoints` (number), `excludeKeyword` (string) |
| **Incident Log Autopsy** | 42 production logs → Filter → **Group** by service (all 7 aggregations) → Sort | `minStatus` (number) |

---

## Quickstart

### Prerequisites
- Node.js `>= 20` (exported standalone `.mjs` servers run on Node `>= 18` with zero dependencies)
- Optional: `kiro-cli` for live MCP tool and Kiro Power execution

### Install & Run Studio Locally
```bash
npm install
npm run dev
```
Open `http://localhost:5173`.

### Run Full Verification Suite (Build + Strict Typecheck + 381 Tests incl. 12 PBT Properties & E2E Stdio Parity)
```bash
npm run verify
```
Run only the `fast-check` Property-Based Testing suite (12 formal properties, P1–P12):
```bash
npm run test:pbt
# Increase iterations or replay a seed:
FC_NUM_RUNS=500 npm run test:pbt
```

### Use Live with `kiro-cli`
Build the workspace MCP server (already wired in `.kiro/settings/mcp.json`):
```bash
npm run build:engine && npm run build:mcp
kiro-cli mcp status --name hexpipes
kiro-cli chat --v3 --require-mcp-startup "Call list_pipes and run_pipe for github-issue-triage with default params"
```

### Install the HEXPIPES Kiro Power
```bash
kiro-cli powers install ./power
```

### Run an Exported Standalone MCP Server (Zero `npm install`)
Download `<pipe-id>-mcp.mjs` from the Studio's **Export MCP** tab and register it in `.kiro/settings/mcp.json`:
```json
{
  "mcpServers": {
    "github-issue-triage": {
      "command": "node",
      "args": ["/path/to/github-issue-triage-mcp.mjs"]
    }
  }
}
```

---

## How Kiro Powered Development (`.kiro/` Directory)

The root `.kiro/` directory is tracked intentionally and contains every Kiro artifact used to build and verify HEXPIPES:

| Path | Purpose |
| --- | --- |
| `.kiro/specs/hexpipes-core/` | Native Kiro V3 Spec Mode artifacts (`.config.kiro`, EARS `requirements.md`, `design.md` with 11 formal correctness properties P1–P11, `tasks.md` with 39-wave task dependency graph) |
| `.kiro/steering/` | 4 layered steering documents (`product.md` & `architecture.md` loaded `always`; `testing-pbt.md` & `design-system.md` scoped via `fileMatchPattern`) |
| `.kiro/agents/` | 4 validated custom Kiro agents (`hexpipes-architect`, `hexpipes-pbt-auditor`, `hexpipes-mcp-smith`, `hexpipes-ui-craftsman`) — all passing `kiro-cli agent validate` |
| `.kiro/hooks/` | 3 `v1` lifecycle hooks (`PostFileSave` engine PBT guard, `PostFileSave` MCP parity guard, `Stop` workspace typecheck gate) |
| `.kiro/settings/mcp.json` | Live workspace MCP server configuration wiring `@hexpipes/mcp-server` into `kiro-cli` |
| `power/` | Installable Kiro Power bundle (`POWER.md`, `mcp.json`, `skills/pipe-compiler/SKILL.md`) |

### Highlight: Real Bug Caught by Property-Based Testing
During Property 11 (`Browser-to-MCP output parity`), `fast-check` shrunk a failing counterexample where a graph containing a `"__proto__": null` key inside metadata silently lost that property when embedded as a JavaScript object literal (`const GRAPH = {...}`) in the exported `.mjs` server — because `"__proto__":` sets the prototype in JS object literals whereas `JSON.parse` creates an own property. Fixing `compile.ts` with `jsonToJsLiteral()` (rewriting structural `"__proto__":` keys to computed `["__proto__"]:`) restored exact parity across 2,000+ randomized iterations per property.

---

## Test Summary

| Package | Test Files | Tests | Highlights |
| --- | --- | --- | --- |
| `@hexpipes/engine` | 9 | 128 | 12 `fast-check` PBT properties (P1–P12 incl. Yahoo! Pipes De Morgan `block`/`permit` complementarity), authentic Yahoo! Pipes JSON importer, browser-safe MCP protocol extraction, cycle oracle, `__proto__` regression, zero-`eval` safety scan |
| `@hexpipes/mcp-server` | 4 | 167 | Official MCP SDK client integration, path-traversal & symlink/error-sanitization guards, real Node stdio E2E parity across all 4 exported `.mjs` servers |
| `@hexpipes/web` | 5 | 86 | Store reducer & Cycle Guard, Yahoo! Pipes auto-import & 2008 resurrection card, live GitHub Issues & HN Algolia timeout/cache/abort tests, Live MCP Console 4-step handshake & UTF-8 savings math, 1440px framing invariants, 20-node/1,000-record perf smoke test (~23 ms) |
| **Total** | **18** | **381** | **`npm run verify` exits 0** |

---

## License

[MIT](./LICENSE)
