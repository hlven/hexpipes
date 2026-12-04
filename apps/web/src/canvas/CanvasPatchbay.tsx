// The patchbay: pan/zoom world, node and conduit layers, drag-to-connect, cycle guard feedback.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Maximize2, Minus, OctagonAlert, Plus, Redo2, Undo2, Volume2, VolumeX } from 'lucide-react';
import { NODE_KINDS } from '@hexpipes/engine';
import type { NodeKind } from '@hexpipes/engine';
import { useStudio, useStudioStore } from '../state/store';
import { useUi } from '../state/ui';
import { KIND_META } from '../lib/nodeKinds';
import { MIN_ZOOM, NODE_H, NODE_W, clampZoom, fitView, inputJack, outputJack, positionsOf, screenToWorld } from '../lib/geometry';
import type { Point, View } from '../lib/geometry';
import { isEditableTarget, playPatchClick, usePrefersReducedMotion } from '../lib/browser';
import { errorMarks, lineageOf } from './analysis';
import type { Focus } from './analysis';
import { NodeLayer, formatMs } from './NodeLayer';
import { SvgConduitLayer } from './SvgConduitLayer';
import type { WirePreview } from './SvgConduitLayer';

export const TRAY_DRAG_TYPE = 'application/x-hexpipes-kind';
const SNAP_RADIUS = 44;
const FIT_PADDING = 44;
const AUTO_FRAME_MAX_ZOOM = 0.85;
const EMPTY_SET = new Set<string>();

type Gesture =
  | { kind: 'pan'; pointerId: number; startX: number; startY: number; view: View; moved: boolean }
  | { kind: 'node'; pointerId: number; id: string; startX: number; startY: number; origin: Point; moved: boolean }
  | { kind: 'wire'; pointerId: number; from: string; startX: number; startY: number; moved: boolean };

type Wire = { from: string; point: Point; snap: string | null; armed: boolean };

function isNodeKind(value: string): value is NodeKind {
  return (NODE_KINDS as readonly string[]).includes(value);
}

export function CanvasPatchbay() {
  const store = useStudioStore();
  const graph = useStudio((s) => s.graph);
  const sourceFeeds = useStudio((s) => s.sourceFeeds);
  const result = useStudio((s) => s.lastResult);
  const params = useStudio((s) => s.params);
  const selection = useStudio((s) => s.selection);
  const errors = useStudio((s) => s.validationErrors);
  const fitRequest = useStudio((s) => s.fitRequest);
  const rejectedCycle = useStudio((s) => s.rejectedCycle);
  const noticeSeq = useStudio((s) => s.noticeSeq);
  const lastRunMs = useStudio((s) => s.lastRunMs);
  const canUndo = useStudio((s) => s.past.length > 0);
  const canRedo = useStudio((s) => s.future.length > 0);
  const ui = useUi();
  const reducedMotion = usePrefersReducedMotion();

  const viewportRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const userMovedView = useRef(false);
  const [hover, setHover] = useState<Focus>(null);
  const [wire, setWire] = useState<Wire | null>(null);
  const wireRef = useRef(wire);
  wireRef.current = wire;
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const pendingMove = useRef<{ id: string; position: Point } | null>(null);
  const [flash, setFlash] = useState<string[] | null>(null);

  const positions = useMemo(() => positionsOf(graph), [graph]);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const soundRef = useRef(ui.soundOn);
  soundRef.current = ui.soundOn;

  const ran = result.order.length > 0;
  const marks = useMemo(() => errorMarks(graph, errors, flash), [graph, errors, flash]);
  const lineage = useMemo(() => lineageOf(graph, wire ? null : hover), [graph, hover, wire]);
  const flashNodes = useMemo(() => (flash ? new Set(flash) : EMPTY_SET), [flash]);

  // ---- view control ----
  // Always measure the live viewport element: it is the canvas grid cell, so
  // the tray and the dock are already excluded and nothing frames behind them.
  const viewportSize = () => {
    const el = viewportRef.current;
    return { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0 };
  };
  const fit = useCallback(() => {
    const { w, h } = viewportSize();
    if (w === 0 || h === 0) return;
    userMovedView.current = false;
    setView(fitView(graphRef.current, w, h, FIT_PADDING));
  }, []);
  /**
   * Automatic framing on load, preset change, and viewport resize. The whole
   * graph always fits, so the output module is never off-screen; the zoom is
   * capped so small pipes do not balloon.
   */
  const autoFrame = useCallback(() => {
    const { w, h } = viewportSize();
    if (w === 0 || h === 0) return;
    setView(fitView(graphRef.current, w, h, FIT_PADDING, MIN_ZOOM, AUTO_FRAME_MAX_ZOOM));
  }, []);
  const zoomAround = useCallback((factor: number, sx?: number, sy?: number) => {
    const { w, h } = viewportSize();
    const cx = sx ?? w / 2;
    const cy = sy ?? h / 2;
    userMovedView.current = true;
    setView((v) => {
      const k = clampZoom(v.k * factor);
      return { k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) };
    });
  }, []);

  useLayoutEffect(() => {
    userMovedView.current = false;
    autoFrame();
  }, [fitRequest, autoFrame]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!userMovedView.current) autoFrame();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoFrame]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const intensity = e.ctrlKey ? 0.01 : 0.0015;
      zoomAround(Math.exp(-e.deltaY * intensity), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAround]);

  useEffect(() => {
    ui.canvasApi.current = {
      centerWorld: () => {
        const { w, h } = viewportSize();
        return screenToWorld(viewRef.current, (w || 800) / 2, (h || 600) / 2);
      },
      fit,
      zoomBy: (factor) => zoomAround(factor),
    };
    return () => {
      ui.canvasApi.current = null;
    };
  }, [ui.canvasApi, fit, zoomAround]);

  // ---- cycle guard flash ----
  useEffect(() => {
    if (!rejectedCycle) return;
    setFlash(rejectedCycle);
    const timer = setTimeout(() => setFlash(null), 1400);
    return () => clearTimeout(timer);
  }, [rejectedCycle, noticeSeq]);

  // ---- wiring ----
  const toWorld = (clientX: number, clientY: number): Point => {
    const rect = viewportRef.current?.getBoundingClientRect();
    return screenToWorld(viewRef.current, clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0));
  };

  const findSnap = (point: Point): string | null => {
    let best: string | null = null;
    let bestDistance = SNAP_RADIUS;
    for (const node of graphRef.current.nodes) {
      if (!KIND_META[node.kind].hasInput) continue;
      const p = positionsRef.current.get(node.id);
      if (!p) continue;
      const inside = point.x >= p.x && point.x <= p.x + NODE_W && point.y >= p.y && point.y <= p.y + NODE_H;
      const jack = inputJack(p);
      const distance = inside ? 0 : Math.hypot(point.x - jack.x, point.y - jack.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = node.id;
      }
    }
    return best;
  };

  const connect = useCallback(
    (source: string, target: string) => {
      store.dispatch({ type: 'connect', source, target });
      if (soundRef.current) playPatchClick(store.getState().notice?.tone === 'error' ? 'reject' : 'connect');
      setWire(null);
    },
    [store],
  );

  // ---- global pointer tracking for pan, node drag, and wire drag ----
  useEffect(() => {
    const flushMove = () => {
      frame.current = null;
      const move = pendingMove.current;
      pendingMove.current = null;
      if (move) store.dispatch({ type: 'moveNode', id: move.id, position: move.position });
    };
    const onMove = (e: PointerEvent) => {
      const g = gesture.current;
      const armed = wireRef.current?.armed;
      if (!g) {
        if (armed) {
          const point = toWorld(e.clientX, e.clientY);
          setWire((w) => (w ? { ...w, point, snap: findSnap(point) } : w));
        }
        return;
      }
      if (e.pointerId !== g.pointerId) return;
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      if (!g.moved && Math.hypot(dx, dy) > 3) {
        g.moved = true;
        if (g.kind === 'node') store.dispatch({ type: 'checkpoint' });
      }
      if (!g.moved) return;
      if (g.kind === 'pan') {
        userMovedView.current = true;
        setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
      } else if (g.kind === 'node') {
        const k = viewRef.current.k;
        pendingMove.current = { id: g.id, position: { x: Math.round(g.origin.x + dx / k), y: Math.round(g.origin.y + dy / k) } };
        if (frame.current === null) frame.current = requestAnimationFrame(flushMove);
      } else {
        const point = toWorld(e.clientX, e.clientY);
        setWire((w) => (w ? { ...w, point, snap: findSnap(point) } : w));
      }
    };
    const onUp = (e: PointerEvent) => {
      const g = gesture.current;
      if (!g || e.pointerId !== g.pointerId) return;
      gesture.current = null;
      if (g.kind === 'pan' && !g.moved) {
        if (wireRef.current) setWire(null);
        else store.dispatch({ type: 'select', selection: null });
      }
      if (g.kind === 'node' && frame.current !== null) {
        cancelAnimationFrame(frame.current);
        flushMove();
      }
      if (g.kind === 'wire') {
        const w = wireRef.current;
        if (!w) return;
        if (w.snap) connect(w.from, w.snap);
        else if (!g.moved) setWire({ ...w, armed: true });
        else setWire(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
    // toWorld and findSnap read refs only, so they are safe to omit.
  }, [store, connect]);

  // ---- keyboard shortcuts ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        store.dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        store.dispatch({ type: 'redo' });
      } else if (mod) {
        return;
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!store.getState().selection) return;
        e.preventDefault();
        store.dispatch({ type: 'deleteSelection' });
      } else if (e.key === 'Escape') {
        if (wireRef.current) setWire(null);
        else store.dispatch({ type: 'select', selection: null });
      } else if (e.key === 'f' || e.key === 'F') {
        fit();
      } else if (e.key === '+' || e.key === '=') {
        zoomAround(1.2);
      } else if (e.key === '-' || e.key === '_') {
        zoomAround(1 / 1.2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, fit, zoomAround]);

  // ---- handlers passed to layers ----
  const onBackgroundPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    gesture.current = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, view: viewRef.current, moved: false };
  };

  const onNodePointerDown = useCallback(
    (e: ReactPointerEvent, nodeId: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const w = wireRef.current;
      if (w?.armed) {
        const target = findSnap(toWorld(e.clientX, e.clientY)) ?? nodeId;
        if (KIND_META[graphRef.current.nodes.find((n) => n.id === target)?.kind ?? 'source'].hasInput) connect(w.from, target);
        else setWire(null);
        return;
      }
      store.dispatch({ type: 'select', selection: { type: 'node', id: nodeId } });
      const origin = positionsRef.current.get(nodeId) ?? { x: 0, y: 0 };
      gesture.current = { kind: 'node', pointerId: e.pointerId, id: nodeId, startX: e.clientX, startY: e.clientY, origin, moved: false };
    },
    [store, connect],
  );

  const onOutputPointerDown = useCallback((e: ReactPointerEvent, nodeId: string) => {
    if (e.button !== 0) return;
    const p = positionsRef.current.get(nodeId);
    if (!p) return;
    if (soundRef.current) playPatchClick('tap');
    setWire({ from: nodeId, point: outputJack(p), snap: null, armed: false });
    gesture.current = { kind: 'wire', pointerId: e.pointerId, from: nodeId, startX: e.clientX, startY: e.clientY, moved: false };
  }, []);

  const onOutputArm = useCallback((nodeId: string) => {
    const p = positionsRef.current.get(nodeId);
    if (!p) return;
    const jack = outputJack(p);
    setWire({ from: nodeId, point: { x: jack.x + 80, y: jack.y }, snap: null, armed: true });
  }, []);

  const onInputClick = useCallback(
    (nodeId: string) => {
      const w = wireRef.current;
      if (w) connect(w.from, nodeId);
      else store.dispatch({ type: 'select', selection: { type: 'node', id: nodeId } });
    },
    [store, connect],
  );

  const onSelectNode = useCallback((id: string) => store.dispatch({ type: 'select', selection: { type: 'node', id } }), [store]);
  const onSelectEdge = useCallback((id: string) => {
    if (wireRef.current) {
      setWire(null);
      return;
    }
    store.dispatch({ type: 'select', selection: { type: 'edge', id } });
  }, [store]);
  const onNudge = useCallback(
    (id: string, dx: number, dy: number) => {
      const p = positionsRef.current.get(id);
      if (!p) return;
      store.dispatch({ type: 'checkpoint', key: 'nudge:' + id });
      store.dispatch({ type: 'moveNode', id, position: { x: p.x + dx, y: p.y + dy } });
    },
    [store],
  );

  // ---- tray drop ----
  const onDragOver = (e: ReactDragEvent) => {
    if (e.dataTransfer.types.includes(TRAY_DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: ReactDragEvent) => {
    const kind = e.dataTransfer.getData(TRAY_DRAG_TYPE);
    if (!isNodeKind(kind)) return;
    e.preventDefault();
    const world = toWorld(e.clientX, e.clientY);
    store.dispatch({ type: 'addNode', kind, position: { x: world.x - NODE_W / 2, y: world.y - NODE_H / 2 } });
    if (soundRef.current) playPatchClick('tap');
  };

  const wirePreview: WirePreview | null = (() => {
    if (!wire) return null;
    const fromPos = positions.get(wire.from);
    if (!fromPos) return null;
    const snapPos = wire.snap ? positions.get(wire.snap) : undefined;
    return { from: outputJack(fromPos), to: snapPos ? inputJack(snapPos) : wire.point, snapped: !!snapPos };
  })();

  const gridSize = 24 * view.k;
  const outTrace = graph.nodes.find((n) => n.kind === 'output');
  const outCount = outTrace ? result.nodeTraces[outTrace.id]?.outCount : undefined;

  return (
    <section className="patchbay" aria-label="Patchbay canvas">
      <div
        ref={viewportRef}
        className={'patchbay__viewport' + (wire ? ' is-wiring' : '')}
        style={{
          backgroundSize: gridSize + 'px ' + gridSize + 'px, ' + gridSize * 5 + 'px ' + gridSize * 5 + 'px, ' + gridSize * 5 + 'px ' + gridSize * 5 + 'px',
          backgroundPosition: view.x + 'px ' + view.y + 'px',
        }}
        onPointerDown={onBackgroundPointerDown}
        onDragOver={onDragOver}
        onDrop={onDrop}
        data-testid="patchbay-viewport"
      >
        <div className="patchbay__world" style={{ transform: 'translate3d(' + view.x + 'px,' + view.y + 'px,0) scale(' + view.k + ')' }}>
          <SvgConduitLayer
            graph={graph}
            positions={positions}
            edgeTraces={result.edgeTraces}
            ran={ran}
            params={params}
            marks={marks}
            selectedEdge={selection?.type === 'edge' ? selection.id : null}
            lineage={lineage}
            reducedMotion={reducedMotion}
            wire={wirePreview}
            onHover={setHover}
            onSelect={onSelectEdge}
          />
          <NodeLayer
            graph={graph}
            positions={positions}
            nodeTraces={result.nodeTraces}
            ran={ran}
            params={params}
            marks={marks}
            selectedNode={selection?.type === 'node' ? selection.id : null}
            lineage={lineage}
            wiringFrom={wire?.from ?? null}
            snapTarget={wire?.snap ?? null}
            flashNodes={flashNodes}
            sourceFeeds={sourceFeeds}
            onNodePointerDown={onNodePointerDown}
            onOutputPointerDown={onOutputPointerDown}
            onOutputArm={onOutputArm}
            onInputClick={onInputClick}
            onHover={setHover}
            onSelect={onSelectNode}
            onNudge={onNudge}
          />
        </div>
        {graph.nodes.length === 0 ? (
          <div className="patchbay__empty">
            <p>The table is clear.</p>
            <p>Drag a module from the tray, or pick a preset above.</p>
          </div>
        ) : null}
      </div>

      <CanvasNotice />

      {wire?.armed ? (
        <div className="patchbay__hint" role="status">
          Wiring from <code>{wire.from}</code>. Click an input port to connect, or press Esc.
        </div>
      ) : null}

      <div className="canvas__footer">
      <div className="hud" role="toolbar" aria-label="Canvas controls">
        <button type="button" className="hud__btn" onClick={fit} title="Fit view (F)">
          <Maximize2 size={14} aria-hidden="true" />
          <span>Fit view</span>
        </button>
        <span className="hud__sep" />
        <button type="button" className="hud__btn hud__btn--icon" onClick={() => zoomAround(1 / 1.2)} aria-label="Zoom out" title="Zoom out (−)">
          <Minus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="hud__btn hud__zoom"
          onClick={() => zoomAround(1 / view.k)}
          title="Reset zoom to 100%"
          aria-label={'Zoom ' + Math.round(view.k * 100) + '%, reset to 100%'}
        >
          {Math.round(view.k * 100)}%
        </button>
        <button type="button" className="hud__btn hud__btn--icon" onClick={() => zoomAround(1.2)} aria-label="Zoom in" title="Zoom in (+)">
          <Plus size={14} aria-hidden="true" />
        </button>
        <span className="hud__sep" />
        <button type="button" className="hud__btn hud__btn--icon" disabled={!canUndo} onClick={() => store.dispatch({ type: 'undo' })} aria-label="Undo" title="Undo (Ctrl+Z)">
          <Undo2 size={14} aria-hidden="true" />
        </button>
        <button type="button" className="hud__btn hud__btn--icon" disabled={!canRedo} onClick={() => store.dispatch({ type: 'redo' })} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={14} aria-hidden="true" />
        </button>
        <span className="hud__sep" />
        <button
          type="button"
          className={'hud__btn hud__btn--icon' + (ui.soundOn ? ' is-on' : '')}
          onClick={() => {
            const next = !ui.soundOn;
            ui.setSoundOn(next);
            if (next) playPatchClick('tap');
          }}
          aria-pressed={ui.soundOn}
          aria-label={ui.soundOn ? 'Turn patch sounds off' : 'Turn patch sounds on'}
          title={ui.soundOn ? 'Patch sounds on' : 'Patch sounds off'}
        >
          {ui.soundOn ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
        </button>
      </div>

      <div className="scope" aria-live="polite">
        <span>
          <b>{graph.nodes.length}</b> nodes
        </span>
        <span>
          <b>{graph.edges.length}</b> wires
        </span>
        {ran ? (
          <>
            <span>
              <b>{outCount ?? 0}</b> records out
            </span>
            <span className="scope__run" title="Full executePipe run, measured in the browser">
              ran in <b>{formatMs(lastRunMs)}</b>
            </span>
          </>
        ) : (
          <span className="scope__err">
            <b>{errors.length}</b> {errors.length === 1 ? 'error' : 'errors'} · not run
          </span>
        )}
      </div>
      </div>
    </section>
  );
}

function CanvasNotice() {
  const notice = useStudio((s) => s.notice);
  const store = useStudioStore();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => store.dispatch({ type: 'dismissNotice', id: notice.id }), notice.tone === 'error' ? 6000 : 3200);
    return () => clearTimeout(timer);
  }, [notice, store]);
  if (!notice) return null;
  if (notice.tone === 'error' && notice.message.startsWith('Cycle detected')) {
    return (
      <div className="cycle-alert" role="alert" key={notice.id}>
        <OctagonAlert className="cycle-alert__icon" size={18} strokeWidth={2.2} aria-hidden="true" />
        <div className="cycle-alert__body">
          <span className="cycle-alert__title">Cycle guard rejected the connection</span>
          <code className="cycle-alert__path">{notice.message}</code>
        </div>
        <button type="button" className="toast__close cycle-alert__close" onClick={() => store.dispatch({ type: 'dismissNotice', id: notice.id })} aria-label="Dismiss">
          ×
        </button>
      </div>
    );
  }
  return (
    <div className={'toast toast--' + notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'} key={notice.id}>
      <span className="toast__dot" aria-hidden="true" />
      <span className="toast__msg">{notice.message}</span>
      <button type="button" className="toast__close" onClick={() => store.dispatch({ type: 'dismissNotice', id: notice.id })} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
