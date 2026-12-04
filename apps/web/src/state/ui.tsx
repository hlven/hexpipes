// UI-only preferences that never affect pipe output: dock tab, panel sizes, sound.
import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, ReactNode } from 'react';
import type { Point } from '../lib/geometry';

export type DockTab = 'xray' | 'params' | 'mcp' | 'export';

export type CanvasApi = {
  /** World coordinates of the viewport centre. */
  centerWorld(): Point;
  fit(): void;
  zoomBy(factor: number): void;
};

export type ImportMode = 'auto' | 'records' | 'pipe';

export type UiState = {
  tab: DockTab;
  setTab(tab: DockTab): void;
  dockOpen: boolean;
  setDockOpen(open: boolean): void;
  dockWidth: number;
  setDockWidth(width: number): void;
  trayCollapsed: boolean;
  setTrayCollapsed(collapsed: boolean): void;
  soundOn: boolean;
  setSoundOn(on: boolean): void;
  canvasApi: MutableRefObject<CanvasApi | null>;
  /** Opens the file picker. Registered by the App's hidden file input. */
  openImport: MutableRefObject<(mode: ImportMode) => void>;
  /** Shows the dock on `tab`. */
  show(tab: DockTab): void;
  /** Increments each time a fresh MCP handshake is requested (Test MCP button). */
  mcpRunRequest: number;
  requestMcpRun(): void;
};

export const DOCK_MIN = 320;
export const DOCK_DEFAULT = 380;
export const DOCK_MAX = 620;

const UiContext = createContext<UiState | null>(null);

export function UiProvider(props: { children: ReactNode }) {
  const [tab, setTab] = useState<DockTab>('xray');
  const [dockOpen, setDockOpen] = useState(true);
  const [dockWidth, setDockWidthRaw] = useState(DOCK_DEFAULT);
  const [trayCollapsed, setTrayCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 1100);
  const [soundOn, setSoundOn] = useState(false);
  const [mcpRunRequest, setMcpRunRequest] = useState(0);
  const canvasApi = useRef<CanvasApi | null>(null);
  const openImport = useRef<(mode: ImportMode) => void>(() => undefined);
  const value = useMemo<UiState>(
    () => ({
      tab,
      setTab,
      dockOpen,
      setDockOpen,
      dockWidth,
      setDockWidth: (w: number) => setDockWidthRaw(Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, w)))),
      trayCollapsed,
      setTrayCollapsed,
      soundOn,
      setSoundOn,
      canvasApi,
      openImport,
      show: (next: DockTab) => {
        setTab(next);
        setDockOpen(true);
      },
      mcpRunRequest,
      requestMcpRun: () => {
        setTab('mcp');
        setDockOpen(true);
        setMcpRunRequest((n) => n + 1);
      },
    }),
    [tab, dockOpen, dockWidth, trayCollapsed, soundOn, mcpRunRequest],
  );
  return <UiContext.Provider value={value}>{props.children}</UiContext.Provider>;
}

export function useUi(): UiState {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('useUi must be used inside <UiProvider>');
  return ui;
}
