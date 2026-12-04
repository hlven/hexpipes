# HEXPIPES

Yahoo! Pipes (2007-2015) brought back as a browser visual dataflow studio that compiles graphs into zero-dependency MCP servers and Kiro Powers.

[Live Studio](https://hlven.github.io/hexpipes/) | [Repository](https://github.com/hlven/hexpipes) | [MIT License](./LICENSE)

Build a JSON or feed pipeline in the browser, inspect records at every wire, check browser-to-MCP output parity live, and export a single-file Node ESM MCP server (`<pipe-id>-mcp.mjs`) plus a Kiro Power (`POWER.md`). No `npm install` needed to run exported servers under `kiro-cli`.

Submission for Kiroween 2026 (Resurrection category).

## Why this exists

Yahoo! Pipes shut down in 2015, and local-first visual data plumbing mostly disappeared with it. Meanwhile, AI agents keep getting handed raw GitHub issue dumps, CVE feeds, and service logs straight inside the prompt window, where token counts blow up and filtering or aggregation can silently drift.

HEXPIPES turns visual dataflow pipes into deterministic MCP tools:

- **Yahoo! Pipes (2007-2015) JSON import**: Drop a legacy Yahoo! Pipes export (`PIPE.working` envelope or `{ modules, wires }` using `fetch`, `textinput`, `numberinput`, `filter` `permit`/`block` with `terminal` parameter wires, `uniq`, `sort`, `truncate`, `rename`, `union`, `_OUTPUT`) into `Import JSON`, or click **Resurrect 2008 Yahoo! Pipe** to load a bundled 2008 pipe. The studio shows a migration report next to the original 2008 JSON and compiles the result straight into an MCP server and Kiro Power.
- **Deterministic visual patchbay**: 9 pure operators (`source`, `param`, `filter`, `transform`, `dedupe`, `sort`, `group`, `union`, `output`) and 12 structured predicates, with no `eval` or `new Function`. Each node displays input/output counts, dropped counts, and execution time.
- **Live public feeds**: Pull live open issues from any public GitHub repo (`owner/repo` via `api.github.com`, PRs stripped automatically) or live Hacker News stories (`hn.algolia.com`), with per-session caching and bundled offline fallback.
- **X-Ray inspector and Cycle Guard**: Click any node or wire to inspect the exact records passing through it. Trying to wire a cycle is blocked immediately by a Kahn/Tarjan validator that reports the exact closed loop.
- **In-browser MCP console**: The **Test MCP** tab imports the compiled server's JSON-RPC 2.0 handler directly in the browser and runs the full 4-step handshake (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`) with live argument edits and a raw-vs-output UTF-8 payload comparison.
- **Zero-dependency MCP export**: `Param` nodes generate a strict JSON Schema `inputSchema` and compile into a standalone Node ESM stdio server (`<pipe-id>-mcp.mjs`) using only Node built-ins (`node:readline`, `node:url`, `node:path`). Drop the file into `.kiro/settings/mcp.json` and run it with plain `node`.
- **Browser-to-MCP parity**: The studio, `@hexpipes/mcp-server`, and exported `<pipe-id>-mcp.mjs` all execute the same bundled pure runner source (`RUNNER_SOURCE`). The UI verifies parity live via an ESM Blob import, and 12 `fast-check` property-based tests check invariants across randomized graphs.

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
    Export["Export .mjs / .hexpipe.json / .zip"]
  end

  subgraph Kiro["Kiro CLI 3.8 Integration"]
    MCP["@hexpipes/mcp-server (Official MCP SDK)"]
    Standalone["Exported <pipe-id>-mcp.mjs (Node Stdio)"]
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

All four presets live as canonical `.hexpipe.json` files shared by the Studio and `@hexpipes/mcp-server`. Together they cover all 9 node kinds and all 12 predicate operators:

| Preset | Pipeline | Runtime params |
| --- | --- | --- |
| **GitHub Issue Triage** | 36 issues (or live GitHub repo) -> Filter -> Dedupe -> Transform -> Sort -> Output | `label` (enum), `minPriority` (number) |
| **CVE Advisory Digest** | 2 feeds merged via Union -> Dedupe -> Filter -> Transform -> Sort | `minCvss` (number), `excludedVendor` (string) |
| **HN Signal Alchemist** | 32 stories (or live HN Algolia API) -> Filter -> Engagement score -> Top-10 Sort | `minPoints` (number), `excludeKeyword` (string) |
| **Incident Log Autopsy** | 42 production logs -> Filter -> Group by service (all 7 aggregations) -> Sort | `minStatus` (number) |

## Quickstart

### Requirements
- Node.js `>= 20` (exported `.mjs` servers run on Node `>= 18` with no dependencies)
- Optional: `kiro-cli` for live MCP tool calls and Kiro Power install

### Run the Studio locally
```bash
npm install
npm run dev
```
Open `http://localhost:5173`.

### Run the full verification suite
Builds all 3 packages, runs strict TypeScript checks (including tests), and executes all 382 tests (12 `fast-check` PBT properties plus real Node stdio E2E parity):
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

### Run an exported standalone MCP server
Download `<pipe-id>-mcp.mjs` from the Studio's **Export** tab and add it to `.kiro/settings/mcp.json`:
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
| `@hexpipes/engine` | 9 | 128 | 12 `fast-check` PBT properties (P1-P12, including Yahoo! Pipes `block`/`permit` De Morgan complementarity), Yahoo! Pipes JSON importer, MCP session extractor, cycle oracle, `__proto__` regression, zero-`eval` check |
| `@hexpipes/mcp-server` | 4 | 167 | Official MCP SDK integration, path-traversal and symlink guards, real Node stdio E2E parity across all 4 exported `.mjs` servers |
| `@hexpipes/web` | 5 | 87 | Store reducer and Cycle Guard, Yahoo! Pipes auto-import and resurrection card, live GitHub/HN timeout/cache/abort tests, Live MCP Console handshake and UTF-8 savings, portaled combobox regression, 20-node/1,000-record perf test |
| **Total** | **18** | **382** | **`npm run verify` exits 0** |

## License

[MIT](./LICENSE)
