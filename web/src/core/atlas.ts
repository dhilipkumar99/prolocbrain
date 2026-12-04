import type { AtlasLabel, AtlasManifest, Vec3 } from './types';

/** A uint8 volume in MNI space with an axis-aligned affine (voxel -> mm). */
export class Volume {
  readonly data: Uint8Array;
  readonly shape: Vec3;
  private readonly inv: { sx: number; sy: number; sz: number; ox: number; oy: number; oz: number };

  constructor(data: Uint8Array, shape: Vec3, affine: number[][]) {
    if (data.length !== shape[0] * shape[1] * shape[2]) throw new Error('volume size does not match shape');
    for (const [r, c] of [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]]) {
      if (Math.abs(affine[r][c]) > 1e-6) throw new Error('only axis-aligned affines are supported');
    }
    this.data = data;
    this.shape = shape;
    this.inv = {
      sx: 1 / affine[0][0], sy: 1 / affine[1][1], sz: 1 / affine[2][2],
      ox: affine[0][3], oy: affine[1][3], oz: affine[2][3],
    };
  }

  /** Nearest-voxel index for an MNI point, or -1 outside the grid. */
  index(x: number, y: number, z: number): number {
    const { sx, sy, sz, ox, oy, oz } = this.inv;
    const i = Math.round((x - ox) * sx);
    const j = Math.round((y - oy) * sy);
    const k = Math.round((z - oz) * sz);
    const [nx, ny, nz] = this.shape;
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
    return i + nx * (j + ny * k); // Fortran order
  }

  sample(x: number, y: number, z: number, fallback = 0): number {
    const idx = this.index(x, y, z);
    return idx < 0 ? fallback : this.data[idx];
  }
}

export interface LocateResult {
  label: AtlasLabel;
  inside: boolean;
  depthMm: number;
}

export class Atlas {
  readonly labels: AtlasLabel[];
  readonly byKey = new Map<string, AtlasLabel[]>();

  constructor(
    readonly manifest: AtlasManifest,
    readonly labelVolume: Volume,
    readonly depthVolume: Volume,
    readonly sulcVolume: Volume,
  ) {
    this.labels = manifest.labels;
    for (const l of this.labels) {
      const list = this.byKey.get(l.key) ?? [];
      list.push(l);
      this.byKey.set(l.key, list);
    }
  }

  label(id: number): AtlasLabel {
    return this.labels[id] ?? this.labels[0];
  }

  locate(p: Vec3): LocateResult {
    const id = this.labelVolume.sample(p[0], p[1], p[2]);
    return { label: this.label(id), inside: id > 0, depthMm: this.depthVolume.sample(p[0], p[1], p[2]) };
  }

  /** Sulcal depth in mm (0 on gyral crowns). */
  sulc(x: number, y: number, z: number): number {
    return this.sulcVolume.sample(x, y, z) / this.manifest.volume.sulcScale;
  }

  /** Label ids for a set of label keys; "*" means every grey-matter label, "cortex" every gyrus. */
  idsForKeys(keys: string[]): Set<number> {
    const out = new Set<number>();
    for (const key of keys) {
      if (key === '*') {
        for (const l of this.labels) if (l.id > 0 && l.group !== 'white-matter' && l.group !== 'ventricle') out.add(l.id);
      } else if (key === 'cortex') {
        for (const l of this.labels) if (l.group === 'cortex') out.add(l.id);
      } else {
        for (const l of this.byKey.get(key) ?? []) out.add(l.id);
      }
    }
    return out;
  }

  displayName(l: AtlasLabel): string {
    if (l.side === 'M' || l.id === 0) return l.name;
    return `${l.name} (${l.side === 'L' ? 'left' : 'right'})`;
  }
}
