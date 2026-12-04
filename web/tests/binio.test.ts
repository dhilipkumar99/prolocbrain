import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeMesh, isGzip } from '../src/core/binio';
import type { AtlasManifest } from '../src/core/types';
import { DATA, hasData, readGz } from './helpers';

function encode(positions: number[][], faces: number[][], labels: number[]): ArrayBuffer {
  const nv = positions.length;
  const lo = [0, 1, 2].map((d) => Math.min(...positions.map((p) => p[d])));
  const hi = [0, 1, 2].map((d) => Math.max(...positions.map((p) => p[d])));
  let size = 36 + nv * 6 + nv;
  size += (4 - (size % 4)) % 4;
  const indexOff = size;
  size += faces.length * 12;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  [0x50, 0x4c, 0x4d, 0x31].forEach((c, i) => v.setUint8(i, c));
  v.setUint32(4, nv, true);
  v.setUint32(8, faces.length, true);
  lo.forEach((x, i) => v.setFloat32(12 + i * 4, x, true));
  hi.forEach((x, i) => v.setFloat32(24 + i * 4, x, true));
  positions.forEach((p, i) => p.forEach((x, d) => {
    const span = hi[d] - lo[d] || 1e-6;
    v.setUint16(36 + (i * 3 + d) * 2, Math.round(((x - lo[d]) / span) * 65535), true);
  }));
  labels.forEach((l, i) => v.setUint8(36 + nv * 6 + i, l));
  faces.flat().forEach((f, i) => v.setUint32(indexOff + i * 4, f, true));
  return buf;
}

describe('PLM1 mesh decoding', () => {
  it('round-trips positions within quantisation error, labels and indices exactly', () => {
    const pos = [[-70.2, -100, -50], [70, 70.5, 80], [0.3, -17.9, 12.25]];
    const m = decodeMesh(encode(pos, [[0, 1, 2]], [3, 200, 7]));
    pos.flat().forEach((x, i) => expect(m.positions[i]).toBeCloseTo(x, 2));
    expect([...m.labels]).toEqual([3, 200, 7]);
    expect([...m.indices]).toEqual([0, 1, 2]);
  });

  it('rejects foreign data', () => {
    expect(() => decodeMesh(new ArrayBuffer(64))).toThrow(/PLM1/);
  });

  it('recognises gzip', () => {
    expect(isGzip(new Uint8Array([0x1f, 0x8b, 8]).buffer)).toBe(true);
    expect(isGzip(new Uint8Array([0x50, 0x4c]).buffer)).toBe(false);
  });

  it.runIf(hasData)('decodes every pipeline mesh and matches the manifest', () => {
    const m = JSON.parse(readFileSync(resolve(DATA, 'brain/atlas.json'), 'utf8')) as AtlasManifest;
    for (const e of m.meshes) {
      const mesh = decodeMesh(readGz(`brain/${e.file}`));
      expect(mesh.positions.length / 3).toBe(e.vertices);
      expect(mesh.indices.length / 3).toBe(e.triangles);
      let max = 0;
      for (const i of mesh.indices) if (i > max) max = i;
      expect(max).toBeLessThan(e.vertices);
    }
  });
});
