import type { Atlas } from './atlas';
import type { GeneData, RegionStat, Vec3 } from './types';

export interface LocalEstimate {
  value: number | null; // Gaussian-weighted mean z-score
  samples: number; // samples within the kernel radius
  nearestMm: number | null;
}

/**
 * Spatial index + kernel estimator over Allen tissue samples for one gene.
 * Samples are optionally mirrored across the midline because only 2 of 6 donors
 * contributed right-hemisphere tissue.
 */
export class GeneLayer {
  readonly limit: number;
  private xs: Float32Array;
  private ys: Float32Array;
  private zs: Float32Array;
  private vs: Float32Array;
  private grid = new Map<number, number[]>();
  private readonly cell: number;

  constructor(readonly gene: GeneData, readonly atlas: Atlas, readonly mirror = true, cellMm = 8) {
    this.cell = cellMm;
    const s = gene.samples;
    const n = s.x.length;
    const total = mirror ? n * 2 : n;
    this.xs = new Float32Array(total);
    this.ys = new Float32Array(total);
    this.zs = new Float32Array(total);
    this.vs = new Float32Array(total);
    for (let i = 0; i < n; i += 1) {
      this.put(i, s.x[i], s.y[i], s.z[i], s.v[i]);
      if (mirror) this.put(n + i, -s.x[i], s.y[i], s.z[i], s.v[i]);
    }
    this.limit = GeneLayer.colourLimit(gene);
  }

  /**
   * Symmetric colour limit: the 95th percentile of |region mean| (regions with >= 3 samples), so region
   * contrasts use the full colour range. Individual samples beyond it saturate. Floor 0.5 SD.
   */
  static colourLimit(gene: GeneData): number {
    const means = Object.values(gene.regionsPooled).filter((s) => s[1] >= 3).map((s) => Math.abs(s[0])).sort((a, b) => a - b);
    if (!means.length) return Math.max(1, Math.abs(gene.range[0]), Math.abs(gene.range[1]));
    const p95 = means[Math.min(means.length - 1, Math.floor(means.length * 0.95))];
    return Math.max(0.5, Math.round(p95 * 10) / 10);
  }

  private key(i: number, j: number, k: number): number {
    return ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
  }

  private put(idx: number, x: number, y: number, z: number, v: number): void {
    this.xs[idx] = x; this.ys[idx] = y; this.zs[idx] = z; this.vs[idx] = v;
    const key = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell), Math.floor(z / this.cell));
    const list = this.grid.get(key);
    if (list) list.push(idx); else this.grid.set(key, [idx]);
  }

  /** Region statistic for an atlas label; pooled = both hemispheres together. */
  region(labelId: number, pooled: boolean): RegionStat | null {
    if (labelId <= 0) return null;
    if (pooled) return this.gene.regionsPooled[this.atlas.label(labelId).key] ?? null;
    return this.gene.regions[String(labelId)] ?? null;
  }

  /** Gaussian-weighted local mean around p (sigma in mm, radius 2.5 sigma). */
  estimate(p: Vec3, sigma = 5): LocalEstimate {
    const r = sigma * 2.5;
    const r2 = r * r;
    const inv2s2 = 1 / (2 * sigma * sigma);
    const c = this.cell;
    const i0 = Math.floor((p[0] - r) / c); const i1 = Math.floor((p[0] + r) / c);
    const j0 = Math.floor((p[1] - r) / c); const j1 = Math.floor((p[1] + r) / c);
    const k0 = Math.floor((p[2] - r) / c); const k1 = Math.floor((p[2] + r) / c);
    let wsum = 0; let vsum = 0; let n = 0; let best = Infinity;
    for (let i = i0; i <= i1; i += 1) {
      for (let j = j0; j <= j1; j += 1) {
        for (let k = k0; k <= k1; k += 1) {
          const list = this.grid.get(this.key(i, j, k));
          if (!list) continue;
          for (const idx of list) {
            const dx = this.xs[idx] - p[0]; const dy = this.ys[idx] - p[1]; const dz = this.zs[idx] - p[2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < best) best = d2;
            if (d2 > r2) continue;
            const w = Math.exp(-d2 * inv2s2);
            wsum += w; vsum += w * this.vs[idx]; n += 1;
          }
        }
      }
    }
    return {
      value: wsum > 1e-6 ? vsum / wsum : null,
      samples: n,
      nearestMm: Number.isFinite(best) ? Math.sqrt(best) : null,
    };
  }

  /** Regions ranked by pooled mean z-score (only regions with >= minSamples). */
  ranked(minSamples = 3): { key: string; stat: RegionStat }[] {
    return Object.entries(this.gene.regionsPooled)
      .filter(([, s]) => s[1] >= minSamples)
      .map(([key, stat]) => ({ key, stat }))
      .sort((a, b) => b.stat[0] - a.stat[0]);
  }
}
