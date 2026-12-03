---
inclusion: fileMatch
fileMatchPattern: "apps/web/**"
---

# HEXPIPES — Visual Design System & UX Craft

## Aesthetic Direction
**Obsidian Drafting Table × Analog Patchbay × Precision Oscilloscope.**
Resurrecting Yahoo! Pipes (2007) as an heirloom engineering instrument — tactile, dark, warm, razor-sharp, atmospheric without a single cartoon pumpkin or generic purple-neon AI gradient.

## Color Tokens
- `--bg-table: #111215` — Deep obsidian drafting surface (dotted micro-grid `#22252C`)
- `--bg-panel: #181A1F` — Instrument bezel / side dock
- `--bg-card: #1F2229` — Raised node module body (1px border `#2E323C`, subtle inner top highlight `rgba(255,255,255,0.04)`)
- `--ink-primary: #EDE7DC` — Warm bone-paper primary typography
- `--ink-secondary: #9C968B` — Muted drafting-pencil secondary text
- `--copper: #D98A3C` — Burnished copper active conduits, selection focus, primary CTA
- `--patina: #57B894` — Phosphor patina verified execution, surviving packet pulses, MCP parity badge
- `--cinnabar: #D45B49` — Cinnabar rust cycle alerts, dropped records, validation errors
- `--brass-muted: #7C6A50` — Inactive conduit wires and port collars

## Typography
- Brand wordmark only: `'Fraunces', Georgia, serif` (optical size, subtle literary gravitas)
- Primary UI: `'IBM Plex Sans', system-ui, sans-serif` (clean, engineered legibility)
- Data, ports, counts, JSON, code, schemas: `'JetBrains Mono', ui-monospace, monospace`
- Strictly sentence case on buttons and navigation labels. Avoid decorative ALL-CAPS eyebrow clutter and avoid single-word colored headline accents.

## Layout & Spatial Hierarchy
- **Top Instrument Strip (52px)**: `HEXPIPES` wordmark, Preset selector pills (4 rich presets), Live Param quick-bar, `Import JSON`, `Run Parity`, and primary copper `Export MCP` button.
- **Left Module Tray (220px collapsible)**: Compact draggable/clickable node palette grouped cleanly (Inputs, Operators, Output) + keyboard shortcut hints.
- **Centerpiece Full-Bleed Patchbay Canvas (flex: 1)**:
  - Custom interactive pan/zoom SVG + HTML node layer (smooth cubic Bezier copper conduits with animated packet pulses scaled by record count, live count pill on every wire midpoint, hover highlight of upstream/downstream lineage).
  - Drag nodes smoothly, drag from output brass jack to input jack to wire, instant red Cycle Guard feedback if a connection forms a cycle, `Delete`/`Backspace` removes selected node/wire, `Fit View` + zoom controls in bottom-left.
- **Right X-Ray & Compiler Dock (380px resizable/toggleable)**:
  - Tab 1 (`X-Ray`): Inspect selected Node or Wire — live `IN` / `OUT` / `DROPPED` telemetry strip, inline node config editor (edits immediately re-run the entire graph in <5ms!), and Table / JSON payload preview.
  - Tab 2 (`Params & Run`): Interactive form auto-generated from `Param` nodes so users test live MCP tool arguments immediately.
  - Tab 3 (`Export MCP`): Live generated standalone `server.mjs` / TypeScript MCP server code, derived JSON Schema, copyable `.kiro/settings/mcp.json`, copyable `POWER.md` Kiro Power bundle, `Download Standalone MCP (.mjs)` + `Download Pipe (.hexpipe.json)` + `Download Full Bundle (.zip)` + live `Parity Verified` badge.

## UX Quality Floor
- Preloads `GitHub Issue Triage -> MCP` immediately on open with live animated packet flow — zero empty screen, zero onboarding wall.
- Responsive layout, clean keyboard navigation, visible focus rings, `prefers-reduced-motion` support, optional subtle Web Audio tactile patch-click toggle (OFF by default).
- Active, direct microcopy (`Connect port`, `Export MCP server`, `Cycle detected: filter-1 -> group-1 -> filter-1`).
