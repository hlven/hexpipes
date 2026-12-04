import type { ParityState } from '../state/store';

/** Patina when the compiled runner matches the browser, cinnabar when it does not. */
export function ParityBadge(props: { parity: ParityState; compact?: boolean; hasLive?: boolean }) {
  const { parity, compact, hasLive } = props;
  const verifiedLabel = hasLive ? 'Snapshot parity verified' : 'Parity verified';
  switch (parity.status) {
    case 'verified':
      return (
        <span className="badge badge--ok" role="status" title={'Compiled runner output hash ' + parity.outputHash}>
          <span className="badge__dot" aria-hidden="true" />
          {verifiedLabel}{compact ? '' : ' · ' + parity.outputHash}
        </span>
      );
    case 'failed':
      return (
        <span className="badge badge--err" role="status" title={'First differing path: ' + parity.firstDifferingPath}>
          <span className="badge__dot" aria-hidden="true" />
          Parity failed · {parity.firstDifferingPath}
        </span>
      );
    case 'running':
      return (
        <span className="badge badge--busy" role="status">
          <span className="badge__dot" aria-hidden="true" />
          Verifying…
        </span>
      );
    case 'stale':
      return (
        <span className="badge" role="status">
          <span className="badge__dot" aria-hidden="true" />
          Re-verify needed
        </span>
      );
    case 'unavailable':
      return (
        <span className="badge badge--err" role="status" title={parity.message}>
          <span className="badge__dot" aria-hidden="true" />
          {compact ? 'Not compilable' : 'Not compilable · ' + parity.message}
        </span>
      );
    case 'idle':
      return (
        <span className="badge" role="status">
          <span className="badge__dot" aria-hidden="true" />
          Not verified
        </span>
      );
  }
}
