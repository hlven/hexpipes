// Module tray: drag a kind onto the canvas, or click to drop it at the view centre.
import { useRef } from 'react';
import { History, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { NodeKind } from '@hexpipes/engine';
import { KIND_META, TRAY_GROUPS } from '../lib/nodeKinds';
import { KindIcon } from '../lib/icons';
import { NODE_H, NODE_W } from '../lib/geometry';
import { playPatchClick } from '../lib/browser';
import { useStudioStore } from '../state/store';
import { useUi } from '../state/ui';
import { TRAY_DRAG_TYPE } from '../canvas/CanvasPatchbay';

const SHORTCUTS: [string, string][] = [
  ['Del', 'Remove selection'],
  ['Ctrl Z', 'Undo'],
  ['Ctrl ⇧ Z', 'Redo'],
  ['F', 'Fit view'],
  ['Esc', 'Cancel wire'],
  ['Arrows', 'Nudge node'],
];

export function LeftModuleTray() {
  const store = useStudioStore();
  const ui = useUi();
  const clicks = useRef(0);
  const collapsed = ui.trayCollapsed;

  const addAtCenter = (kind: NodeKind) => {
    const center = ui.canvasApi.current?.centerWorld() ?? { x: 400, y: 300 };
    // Stagger repeated clicks so new modules never stack exactly.
    const step = (clicks.current++ % 5) * 28;
    store.dispatch({ type: 'addNode', kind, position: { x: center.x - NODE_W / 2 + step, y: center.y - NODE_H / 2 + step } });
    if (ui.soundOn) playPatchClick('tap');
  };

  return (
    <aside className={'tray' + (collapsed ? ' is-collapsed' : '')} aria-label="Module tray">
      <div className="tray__head">
        {!collapsed ? <span className="tray__title">Modules</span> : null}
        <button
          type="button"
          className="icon-btn"
          onClick={() => ui.setTrayCollapsed(!collapsed)}
          aria-label={collapsed ? 'Expand module tray' : 'Collapse module tray'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand module tray' : 'Collapse module tray'}
        >
          {collapsed ? <PanelLeftOpen size={15} aria-hidden="true" /> : <PanelLeftClose size={15} aria-hidden="true" />}
        </button>
      </div>
      <div className="tray__scroll">
        {TRAY_GROUPS.map((group) => (
          <div className="tray__group" key={group.title} role="group" aria-label={group.title}>
            {!collapsed ? <div className="tray__group-title">{group.title}</div> : <div className="tray__rule" />}
            {group.kinds.map((kind) => {
              const meta = KIND_META[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  className={'module-chip module-chip--' + kind}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(TRAY_DRAG_TYPE, kind);
                    e.dataTransfer.setData('text/plain', kind);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onClick={() => addAtCenter(kind)}
                  title={'Add ' + meta.label.toLowerCase() + ': ' + meta.hint + '. Drag onto the canvas or click.'}
                  aria-label={'Add ' + meta.label + ' node'}
                >
                  <span className="module-chip__icon">
                    <KindIcon kind={kind} size={15} />
                  </span>
                  {!collapsed ? (
                    <span className="module-chip__text">
                      <span className="module-chip__label">{meta.label}</span>
                      <span className="module-chip__hint">{meta.hint}</span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="tray__resurrect">
        <button
          type="button"
          className={'resurrect-btn' + (collapsed ? ' resurrect-btn--icon' : '')}
          onClick={() => {
            store.dispatch({ type: 'resurrectYahooPipe' });
            ui.show('xray');
            if (ui.soundOn) playPatchClick('tap');
          }}
          aria-label="Resurrect 2008 Yahoo! Pipe"
          title="Import a 2008-format Yahoo! Pipes JSON reconstruction and rebuild it as a HEXPIPES pipe"
        >
          <History size={15} strokeWidth={1.75} aria-hidden="true" />
          {!collapsed ? <span>Resurrect 2008 Yahoo! Pipe</span> : null}
        </button>
      </div>
      {!collapsed ? (
        <dl className="tray__keys" aria-label="Keyboard shortcuts">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt>
                <kbd>{key}</kbd>
              </dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </aside>
  );
}
