import { describe, expect, it } from 'vitest';
import { Atlas, Volume } from '../src/core/atlas';
import { DIVERGING, rgbToHex, zToUnit } from '../src/core/colormap';
import { GeneLayer } from '../src/core/expression';
import type { AtlasManifest, GeneData } from '../src/core/types';

const tinyAtlas = () => {
  const m = {
    labels: [
      { id: 0, key: 'background', name: 'Outside', side: 'M', group: 'outside', color: '#000000', info: '', lobe: null, centroid: [], voxels: 0 },
      { id: 1, key: 'putamen', name: 'Putamen', side: 'L', group: 'basal-ganglia', color: '#ffa53d', info: '', lobe: null, centroid: [-25, 2, 1], voxels: 1 },
      { id: 2, key: 'putamen', name: 'Putamen', side: 'R', group: 'basal-ganglia', color: '#ffa53d', info: '', lobe: null, centroid: [25, 2, 1], voxels: 1 },
    ],
    volume: { sulcScale: 8 },
  } as unknown as AtlasManifest;
  const v = new Volume(new Uint8Array(1), [1, 1, 1], [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
  return new Atlas(m, v, v, v);
};

const gene = (): GeneData => ({
  symbol: 'TEST', allenSymbol: 'TEST', name: 'test', entrez: 1, probes: 1, donors: ['a'], nSamples: 3,
  range: [-2.5, 1.5],
  samples: { x: [-25, -25, -40], y: [2, 4, 2], z: [1, 1, 1], v: [2, 1, -1], label: [1, 1, 0], donor: [0, 0, 0] },
  regions: { 1: [1.5, 2, 1] }, regionsPooled: { putamen: [1.5, 2, 1] },
  cellTypes: {}, protein: {},
});

describe('GeneLayer', () => {
  it('sets the colour limit from region means, with a floor', () => {
    expect(new GeneLayer(gene(), tinyAtlas()).limit).toBe(2.5); // too few samples per region: sample range
    const g = gene();
    g.regionsPooled = { a: [1.23, 5, 2], b: [-0.4, 5, 2] };
    expect(new GeneLayer(g, tinyAtlas()).limit).toBe(1.2);
    g.regionsPooled = { a: [0.1, 5, 2] };
    expect(new GeneLayer(g, tinyAtlas()).limit).toBe(0.5);
  });

  it('weights near samples more than far ones', () => {
    const e = new GeneLayer(gene(), tinyAtlas(), false).estimate([-25, 2, 1], 5);
    expect(e.samples).toBe(2); // the sample 15 mm away is outside 2.5 sigma
    expect(e.value!).toBeGreaterThan(1.5);
    expect(e.value!).toBeLessThan(2);
    expect(e.nearestMm).toBeCloseTo(0);
  });

  it('mirrors samples across the midline only when asked', () => {
    expect(new GeneLayer(gene(), tinyAtlas(), false).estimate([25, 2, 1]).value).toBeNull();
    expect(new GeneLayer(gene(), tinyAtlas(), true).estimate([25, 2, 1]).value).not.toBeNull();
  });

  it('reads lateralised and pooled region statistics', () => {
    const l = new GeneLayer(gene(), tinyAtlas());
    expect(l.region(1, false)).toEqual([1.5, 2, 1]);
    expect(l.region(2, false)).toBeNull();
    expect(l.region(2, true)).toEqual([1.5, 2, 1]);
    expect(l.region(0, true)).toBeNull();
  });
});

describe('colormap', () => {
  it('clamps and hits its end stops', () => {
    expect(rgbToHex(DIVERGING.at(zToUnit(-99, 2)))).toBe('#1f4fbf');
    expect(rgbToHex(DIVERGING.at(zToUnit(0, 2)))).toBe('#cfd4dc');
    expect(rgbToHex(DIVERGING.at(zToUnit(99, 2)))).toBe('#d7301f');
  });
});
