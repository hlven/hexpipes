import { describe, expect, it } from 'vitest';
import type { ValidationError } from '@hexpipes/engine';
import { compareRuns } from '../src/parity/runCompiled';
import { PRESETS } from '../src/presets';
import { NODE_W, conduitPath, fitView } from '../src/lib/geometry';

const mismatch: ValidationError = { code: 'PARAM_TYPE_MISMATCH', message: 'Parameter label expects string' };

describe('compareRuns', () => {
  it('passes identical errors and outputs', () => {
    const report = compareRuns({ output: { records: [] }, errors: [] }, { output: { records: [] }, errors: [] });
    expect(report.parity).toBe(true);
  });

  it('never equates an errored null output with a valid null output', () => {
    const report = compareRuns({ output: null, errors: [] }, { output: null, errors: [mismatch] });
    expect(report).toEqual({ parity: false, firstDifferingPath: '/errors/0' });
  });

  it('reports the first differing error code', () => {
    const report = compareRuns(
      { output: null, errors: [mismatch] },
      { output: null, errors: [{ code: 'PARAM_ENUM_MISMATCH', message: 'x' }] },
    );
    expect(report).toEqual({ parity: false, firstDifferingPath: '/errors/0/code' });
  });

  it('compares outputs once the errors match', () => {
    const report = compareRuns({ output: { a: 1 }, errors: [] }, { output: { a: 2 }, errors: [] });
    expect(report).toEqual({ parity: false, firstDifferingPath: '/a' });
  });
});

describe('preset framing', () => {
  // 1440 x 900 window: 196px tray, 380px dock, 52px strip.
  const canvas = { w: 1440 - 196 - 380, h: 900 - 52 };

  it.each(PRESETS.map((p) => [p.label, p] as const))('%s frames at a readable zoom with every module in view', (_label, preset) => {
    const view = fitView(preset.graph, canvas.w, canvas.h, 44, 0.25, 0.85);
    expect(view.k).toBeGreaterThanOrEqual(0.68);
    expect(view.k).toBeLessThanOrEqual(0.85);
    for (const node of preset.graph.nodes) {
      const p = node.position ?? { x: 0, y: 0 };
      expect(view.x + p.x * view.k).toBeGreaterThanOrEqual(0);
      expect(view.x + (p.x + NODE_W) * view.k).toBeLessThanOrEqual(canvas.w);
    }
  });
});

describe('conduitPath', () => {
  it('routes a backward wire through the gap above the target instead of across modules', () => {
    const path = conduitPath({ x: 870, y: 252 }, { x: 0, y: 466 });
    expect(path.mid).toEqual({ x: 435, y: 382 });
    expect(path.d).toContain(' L0 382');
  });
});
