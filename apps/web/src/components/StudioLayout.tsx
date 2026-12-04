// Layout shell: strip on top, tray left, canvas centre, resizable dock right.
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { DOCK_DEFAULT, DOCK_MAX, DOCK_MIN, useUi } from '../state/ui';
import type { DockTab } from '../state/ui';
import { useStudio } from '../state/store';

const TABS: { id: DockTab; label: string }[] = [
  { id: 'xray', label: 'X-Ray' },
  { id: 'params', label: 'Params' },
  { id: 'mcp', label: 'Test MCP' },
  { id: 'export', label: 'Export' },
];

function DockResizer() {
  const ui = useUi();
  const drag = useRef<{ startX: number; width: number } | null>(null);
  return (
    <div
      className="dock__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize dock"
      aria-valuemin={DOCK_MIN}
      aria-valuemax={DOCK_MAX}
      aria-valuenow={ui.dockWidth}
      tabIndex={0}
      onPointerDown={(e) => {
        drag.current = { startX: e.clientX, width: ui.dockWidth };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        ui.setDockWidth(drag.current.width + (drag.current.startX - e.clientX));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onDoubleClick={() => ui.setDockWidth(DOCK_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') ui.setDockWidth(ui.dockWidth + 20);
        if (e.key === 'ArrowRight') ui.setDockWidth(ui.dockWidth - 20);
      }}
    />
  );
}

export function StudioLayout(props: { strip: ReactNode; tray: ReactNode; canvas: ReactNode; panes: { [K in DockTab]: ReactNode } }) {
  const ui = useUi();
  const errorCount = useStudio((s) => s.validationErrors.length);
  const paramCount = useStudio((s) => s.graph.nodes.filter((n) => n.kind === 'param').length);
  return (
    <div className="studio" style={{ ['--dock-w' as string]: ui.dockWidth + 'px' }}>
      {props.strip}
      <div className={'studio__body' + (ui.dockOpen ? '' : ' is-dock-closed') + (ui.trayCollapsed ? ' is-tray-collapsed' : '')}>
        {props.tray}
        <main className="studio__canvas">{props.canvas}</main>
        {ui.dockOpen ? (
          <aside className="dock" aria-label="Inspector and compiler">
            <DockResizer />
            <div className="dock__tabs" role="tablist" aria-label="Dock">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={'dock-tab-' + t.id}
                  aria-selected={ui.tab === t.id}
                  aria-controls={'dock-panel-' + t.id}
                  className={'dock__tab' + (ui.tab === t.id ? ' is-active' : '')}
                  onClick={() => ui.setTab(t.id)}
                >
                  {t.label}
                  {t.id === 'xray' && errorCount > 0 ? <span className="dock__tab-count dock__tab-count--err">{errorCount}</span> : null}
                  {t.id === 'params' && paramCount > 0 ? <span className="dock__tab-count">{paramCount}</span> : null}
                </button>
              ))}
            </div>
            <div className="dock__panel" role="tabpanel" id={'dock-panel-' + ui.tab} aria-labelledby={'dock-tab-' + ui.tab}>
              {props.panes[ui.tab]}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
