import { useEffect, useRef, useState } from 'react';
import { StudioLayout } from './components/StudioLayout';
import { TopInstrumentStrip } from './components/TopInstrumentStrip';
import { LeftModuleTray } from './components/LeftModuleTray';
import { CanvasPatchbay } from './canvas/CanvasPatchbay';
import { XRayTab } from './dock/XRayTab';
import { ParamsRunTab } from './dock/ParamsRunTab';
import { ExportMcpTab } from './dock/ExportMcpTab';
import { TestMcpTab } from './dock/TestMcpTab';
import { StudioProvider, createStudioStore, useStudio, useStudioStore } from './state/store';
import type { StudioStore } from './state/store';
import { UiProvider, useUi } from './state/ui';
import type { ImportMode } from './state/ui';
import { useAutoParity } from './parity/useRunParity';
import { looksLikePipe } from './io/importJson';
import { readFileText } from './lib/browser';

function ImportInput() {
  const store = useStudioStore();
  const ui = useUi();
  const input = useRef<HTMLInputElement>(null);
  const mode = useRef<ImportMode>('auto');
  useEffect(() => {
    ui.openImport.current = (next) => {
      mode.current = next;
      input.current?.click();
    };
  }, [ui.openImport]);
  return (
    <input
      ref={input}
      type="file"
      accept=".json,application/json"
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      data-testid="import-input"
      onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        let text: string;
        try {
          text = await readFileText(file);
        } catch (error) {
          store.dispatch({ type: 'notify', tone: 'error', message: 'Could not read ' + file.name + ': ' + (error instanceof Error ? error.message : String(error)) });
          return;
        }
        const asPipe = mode.current === 'pipe' || (mode.current === 'auto' && looksLikePipe(text, file.name));
        store.dispatch(asPipe ? { type: 'importPipe', text, fileName: file.name } : { type: 'importJson', text, fileName: file.name });
      }}
    />
  );
}

/** Brings the X-Ray tab forward whenever something new is selected on the canvas. */
function SelectionFollower() {
  const selection = useStudio((s) => s.selection);
  const ui = useUi();
  const last = useRef(selection);
  useEffect(() => {
    if (selection && selection !== last.current) ui.setTab('xray');
    last.current = selection;
  }, [selection, ui]);
  return null;
}

function AutoParity() {
  useAutoParity();
  return null;
}

function Studio() {
  return (
    <>
      <StudioLayout
        strip={<TopInstrumentStrip />}
        tray={<LeftModuleTray />}
        canvas={<CanvasPatchbay />}
        panes={{ xray: <XRayTab />, params: <ParamsRunTab />, mcp: <TestMcpTab />, export: <ExportMcpTab /> }}
      />
      <ImportInput />
      <SelectionFollower />
      <AutoParity />
    </>
  );
}

/** The Studio. Opens GitHub Issue Triage, already executed, on first render. */
export function App(props: { store?: StudioStore }) {
  const [store] = useState(() => props.store ?? createStudioStore());
  return (
    <StudioProvider store={store}>
      <UiProvider>
        <Studio />
      </UiProvider>
    </StudioProvider>
  );
}
