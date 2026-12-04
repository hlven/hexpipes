import { useCallback, useEffect } from 'react';
import { useStudio, useStudioStore } from '../state/store';
import type { ParityState } from '../state/store';
import { runParity } from '../state/actions';

/** Current parity state and a callback that re-verifies it. */
export function useRunParity(): { parity: ParityState; run: () => void } {
  const store = useStudioStore();
  const parity = useStudio((s) => s.parity);
  const run = useCallback(() => {
    void runParity(store);
  }, [store]);
  return { parity, run };
}

/** Re-verifies parity shortly after every re-execution, so the badge never goes stale for long. */
export function useAutoParity(delayMs = 400): void {
  const store = useStudioStore();
  const revision = useStudio((s) => s.runRevision);
  useEffect(() => {
    const timer = setTimeout(() => void runParity(store), delayMs);
    return () => clearTimeout(timer);
  }, [store, revision, delayMs]);
}
