import { describe, expect, it } from 'vitest';
import { Volume } from '../src/core/atlas';
import { hasData, loadAtlasFromDisk } from './helpers';

describe('Volume', () => {
  it('indexes in Fortran order with an axis-aligned affine', () => {
    const shape: [number, number, number] = [3, 4, 5];
    const data = new Uint8Array(60).map((_, i) => i);
    const v = new Volume(data, shape, [[2, 0, 0, -2], [0, 2, 0, -4], [0, 0, 2, -6], [0, 0, 0, 1]]);
    // voxel (1, 2, 3) -> mm (0, 0, 0)
    expect(v.sample(0, 0, 0)).toBe(1 + 3 * (2 + 4 * 3));
    expect(v.index(100, 0, 0)).toBe(-1);
  });

  it('refuses oblique affines', () => {
    expect(() => new Volume(new Uint8Array(1), [1, 1, 1], [[1, 0.2, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])).toThrow();
  });
});

describe.runIf(hasData)('MNI atlas lookups (pipeline output)', () => {
  const atlas = loadAtlasFromDisk();
  const cases: [string, [number, number, number], string, string][] = [
    ['left amygdala', [-23, -4, -19], 'amygdala', 'L'],
    ['right thalamus', [11, -18, 7], 'thalamus', 'R'],
    ['right putamen', [25, 2, 1], 'putamen', 'R'],
    ['left hippocampus', [-27, -20, -14], 'hippocampus', 'L'],
    ['right cerebellum', [25, -65, -35], 'cerebellum', 'R'],
    ['left precentral gyrus', [-38, -20, 58], 'precentral-gyrus', 'L'],
    ['right subthalamic nucleus', [12, -13, -5], 'subthalamic-nucleus', 'R'],
    ['pons', [0, -28, -35], 'brainstem', 'M'],
  ];
  for (const [name, p, key, side] of cases) {
    it(`finds the ${name}`, () => {
      const r = atlas.locate(p);
      expect(r.inside).toBe(true);
      expect(r.label.key).toBe(key);
      expect(r.label.side).toBe(side);
    });
  }

  it('reports outside the brain and depth inside it', () => {
    expect(atlas.locate([0, 0, 95]).inside).toBe(false);
    expect(atlas.locate([11, -18, 7]).depthMm).toBeGreaterThan(15);
  });

  it('every label centroid lies inside its own label', () => {
    for (const l of atlas.labels.slice(1)) {
      if (!l.voxels) continue;
      expect(atlas.locate(l.centroid as [number, number, number]).label.id).toBe(l.id);
    }
  });

  it('expands cell-type home keys', () => {
    expect(atlas.idsForKeys(['putamen']).size).toBe(2);
    expect(atlas.idsForKeys(['cortex']).size).toBe(96);
  });
});
