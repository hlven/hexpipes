# HEXPIPES

Yahoo! Pipes (2007-2015) brought back as a browser visual dataflow studio that compiles graphs into zero-dependency MCP servers and Kiro Powers.

[Live Studio](https://hlven.github.io/hexpipes/) | [Repository](https://github.com/hlven/hexpipes) | [MIT License](./LICENSE)

Build a JSON or feed pipeline in the browser, inspect records at every wire, verify browser-to-MCP parity live, and export a single-file Node ESM MCP server (`<pipe-id>-mcp.mjs`) plus a Kiro Power (`POWER.md`). Exported servers run under `kiro-cli` with plain `node` and zero `npm install`, and GitHub triage exports can refresh live open issues on every Kiro call without re-exporting.

Submission for Kiroween 2026 (Resurrection category).

## Why this exists

Yahoo! Pipes shut down in 2015, and local-first visual data plumbing mostly disappeared with it. Meanwhile, AI agents keep getting handed raw GitHub issue dumps, CVE feeds, and service logs straight inside the prompt window, where token counts blow up and filtering or aggregation can silently drift.

HEXPIPES turns visual dataflow pipes into deterministic, reusable MCP tools:

- **Live reusable GitHub MCP export**: Export `github-issue-triage` in **Snapshot** mode (deterministic embedded data) or **Live GitHub** mode (fixed public `owner/repo`, up to 100 latest open issues on the first API page, PRs excluded). In Live GitHub mode, every `tools/call` from `kiro-cli` fetches fresh open issues with built-in Node `fetch` (zero `npm install`, no redirects, 10s deadline, 2 MiB body cap, visible `isError` on throttling or upstream failure) and runs the exact same visual filter, dedupe, and ranking rules. Pass `HEXPIPES_OFFLINE=1` at any time to force the embedded snapshot.
- **Yahoo! Pipes (2007-2015) JSON import**: Drop a legacy Yahoo! Pipes export (`PIPE.working` envelope or bare `{ modules, wires }`) into `Import JSON`, or click **Resurrect 2008 Yahoo! Pipe** to load a bundled 2008-format reconstruction. Supports `fetch`, `fetchdata`, `feedautodiscovery`, `itembuilder`, `textinput`, `urlinput`, `numberinput`, `filter` (`permit`/`block` with De Morgan inversion and `terminal` parameter wires), `uniq`, `sort`, `truncate`, `tail` (preserving incoming order for the last N items), `rename`, `union`, and `_OUTPUT`. Unsupported legacy modules (such as `loop` or `regex` transforms) are reported explicitly in the migration card rather than silently ignored.
- **Deterministic visual patchbay**: 9 pure operators (`source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, `output`) and 12 structured predicates, with zero `eval` or `new Function`. Every node shows input/output counts, dropped counts, and microsecond latency. Workspace drafts persist automatically in `localStorage` across reload, with one-click reset to any preset.
- **Live public feed previews**: Pull live open issues from any public GitHub repo (`owner/repo` via `api.github.com`) or live Hacker News stories (`hn.algolia.com`) right inside the Studio, with per-session caching and bundled offline fallback.
- **X-Ray inspector and Cycle Guard**: Click any node or wire to inspect exact records mid-flight. Attempting to wire a cycle is blocked immediately by a Kahn/Tarjan validator showing the exact closed loop.
- **In-browser MCP console**: The **Test MCP** tab imports the compiled server's JSON-RPC 2.0 protocol handler directly in the browser and executes all 4 steps (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`) with editable tool arguments and exact UTF-8 payload comparison.
- **Verified snapshot parity**: The Studio, `@hexpipes/mcp-server`, and exported `<pipe-id>-mcp.mjs` execute the exact same pure runner source (`RUNNER_SOURCE`), verified live in the browser via ESM Blob import and across randomized graphs by 12 `fast-check` property-based tests.

## Architecture

```mermaid
flowchart LR
  subgraph Engine["@hexpipes/engine (Pure TS Runtime)"]
    V["Validator + Kahn/Tarjan Cycle Guard"]
    R["Pure Runner (9 Operators, 12 Predicates, Zero eval)"]
    C["Zero-Dep MCP + Kiro Power Compiler"]
    V --> R --> C
  end

  subgraph Studio["apps/web (Visual Patchbay Studio)"]
    Canvas["Patchbay Canvas + Wire Telemetry"]
    XRay["X-Ray Inspector + Params + Test MCP"]
    Parity["In-Browser ESM Blob Parity Check"]
    Export["Export Snapshot or Live GitHub .mjs / .zip"]
  end

  subgraph Kiro["Kiro CLI 3.8 Integration"]
    MCP["@hexpipes/mcp-server (Official MCP SDK)"]
    Standalone["Exported <pipe-id>-mcp.mjs (Node Stdio + Optional Live GitHub Refresh)"]
    Power["power/POWER.md + skills/pipe-compiler"]
  end

  Engine --> Studio
  Engine --> MCP
  C --> Standalone
  C --> Power
  MCP <-->|"list_pipes / inspect_pipe / run_pipe / validate_pipe / compile_pipe_to_mcp"| KiroCLI["kiro-cli"]
  Standalone <-->|"JSON-RPC 2.0 NDJSON stdio"| KiroCLI
```

## Included presets

All four presets ship as shared canonical `.hexpipe.json` files loaded identically by the Studio and `@hexpipes/mcp-server`, covering all 9 node kinds and all 12 predicate operators:

| Preset | Pipeline | Runtime params |
| --- | --- | --- |
| **GitHub Issue Triage** | 36 bundled issues (or live GitHub repo preview + Live GitHub MCP export) -> Filter -> Dedupe -> Transform -> Sort -> Output | `label` (enum), `minPriority` (number) |
| **CVE Advisory Digest** | 2 feeds merged via Union -> Dedupe -> Filter -> Transform -> Sort | `minCvss` (number), `excludedVendor` (string) |
| **HN Signal Alchemist** | 32 stories (or live HN Algolia API preview) -> Filter -> Engagement score -> Top-10 Sort | `minPoints` (number), `excludeKeyword` (string) |
| **Incident Log Autopsy** | 42 production logs -> Filter -> Group by service (all 7 aggregations) -> Sort | `minStatus` (number) |

## Quickstart

### Requirements
- Workspace build & test suite (`npm run verify`): Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` (required by locked `jsdom@31` and `vitest@5` in `apps/web`).
- Exported standalone `.mjs` servers: Node.js with ESM and built-in `fetch` (tested on Node 22 and Node 26), zero `npm install`.
- Optional: `kiro-cli` for live MCP tool calls and Kiro Power install.

### Run the Studio locally
```bash
npm install
npm run dev
```
Open `http://localhost:5173`.

### Run the full verification suite
Builds all 3 packages, runs strict TypeScript checks (including tests), and executes all 387 tests (12 `fast-check` PBT properties, mocked-HTTP live-mode stdio subprocess tests for A/B refresh, 429 throttling, and `HEXPIPES_OFFLINE=1`, plus real Node stdio E2E parity):
```bash
npm run verify
```

Run only the property-based tests (P1-P12):
```bash
npm run test:pbt
# Run more iterations or replay a seed:
FC_NUM_RUNS=500 npm run test:pbt
```

### Use with `kiro-cli`
Build the workspace MCP server (already configured in `.kiro/settings/mcp.json`):
```bash
npm run build:engine && npm run build:mcp
kiro-cli mcp status --name hexpipes
kiro-cli chat --v3 --require-mcp-startup "Call list_pipes and run_pipe for github-issue-triage with default params"
```

### Install the Kiro Power
```bash
kiro-cli powers install ./power
```

### Run an exported standalone MCP server (snapshot or live GitHub refresh)
Open the Studio's **Export** tab, pick **Snapshot** or **Live GitHub** (for example `vitejs/vite`), download `<pipe-id>-mcp.mjs`, and add it to `.kiro/settings/mcp.json`:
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
To force embedded snapshot execution on a live-enabled server (for offline testing or deterministic replay), set `HEXPIPES_OFFLINE=1` in the server's `env`.

## Kiro setup (`.kiro/` directory)

All Kiro configuration and spec files stay tracked at the repository root:

| Path | Contents |
| --- | --- |
| `.kiro/specs/hexpipes-core/` | Kiro V3 Spec Mode files (`.config.kiro`, EARS `requirements.md`, `design.md` with formal properties P1-P11, `tasks.md` with 39-wave task graph) |
| `.kiro/steering/` | 4 steering docs (`product.md` and `architecture.md` with `inclusion: always`; `testing-pbt.md` and `design-system.md` scoped with `fileMatchPattern`) |
| `.kiro/agents/` | 4 custom agents (`hexpipes-architect`, `hexpipes-pbt-auditor`, `hexpipes-mcp-smith`, `hexpipes-ui-craftsman`), all passing `kiro-cli agent validate` |
| `.kiro/hooks/` | 3 `v1` hooks (`PostFileSave` engine PBT run, `PostFileSave` MCP parity check, `Stop` workspace typecheck) |
| `.kiro/settings/mcp.json` | Workspace MCP registration for `@hexpipes/mcp-server` |
| `power/` | Local Kiro Power (`POWER.md`, `mcp.json`, `skills/pipe-compiler/SKILL.md`) |

### Bug caught by Property-Based Testing
During Property 11 (browser-to-MCP output parity), `fast-check` shrunk a failing counterexample where output metadata held `{ "__proto__": null }`. The compiler had interpolated serialized JSON directly into a JS object literal (`const GRAPH = {...}`). In JSON, `"__proto__": null` is an ordinary own property; in a JS object literal, it sets the prototype and drops the key. Rewriting structural `"__proto__":` keys to computed `["__proto__"]:` in `packages/engine/src/compile.ts` (`jsonToJsLiteral`) fixed the divergence across 2,000+ randomized runs per property.

## Test summary

| Package | Suites | Tests | Coverage |
| --- | --- | --- | --- |
| `@hexpipes/engine` | 9 | 131 | 12 `fast-check` PBT properties (P1-P12, including Yahoo! Pipes `block`/`permit` De Morgan complementarity), Yahoo! Pipes JSON importer & `tail` slice fidelity, mocked-HTTP live-mode stdio subprocess suite (A/B refresh, 429 throttling, `HEXPIPES_OFFLINE=1`), cycle oracle, `__proto__` regression, zero-`eval` check |
| `@hexpipes/mcp-server` | 4 | 167 | Official MCP SDK integration, path-traversal and symlink guards, real Node stdio E2E parity across all 4 exported `.mjs` servers |
| `@hexpipes/web` | 5 | 89 | Store reducer and Cycle Guard, Yahoo! Pipes auto-import and reconstruction card, live GitHub/HN timeout/cache/abort tests, Live GitHub export UI & `Snapshot parity verified` check, `localStorage` draft persistence & reset, Live MCP Console handshake and UTF-8 savings, portaled combobox regression, 20-node/1,000-record perf test |
| **Total** | **18** | **387** | **`npm run verify` exits 0** |

## License

[MIT](./LICENSE)
