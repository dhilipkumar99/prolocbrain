export type Vec3 = [number, number, number];

export interface AtlasLabel {
  id: number;
  key: string;
  name: string;
  side: 'L' | 'R' | 'M';
  group: string;
  color: string;
  info: string;
  lobe: string | null;
  centroid: number[];
  voxels: number;
}

export interface MeshEntry {
  id: string;
  file: string;
  kind: 'surface' | 'deep';
  part?: 'lh' | 'rh' | 'cerebellum' | 'brainstem';
  label?: number;
  vertices: number;
  triangles: number;
  bytes: number;
}

export interface AtlasManifest {
  space: string;
  volume: {
    file: string;
    depth: string;
    sulc: string;
    sulcScale: number;
    shape: Vec3;
    affine: number[][];
    order: 'F';
    dtype: 'uint8';
  };
  labels: AtlasLabel[];
  meshes: MeshEntry[];
  stats: { triangles: number };
  sources: string[];
}

/** [mean z-score, n samples, n donors] */
export type RegionStat = [number, number, number];

export interface ProteinInfo {
  uniprot?: string;
  name?: string;
  length?: number;
  function?: string[];
  locations?: string[];
  diseases?: string[];
  alphafold?: { id: string; meanPlddt: number; bcif: string; cif: string; pae: string; version: number };
}

export interface GeneData {
  symbol: string;
  allenSymbol: string;
  name: string;
  entrez: number;
  probes: number;
  donors: string[];
  nSamples: number;
  range: [number, number];
  samples: { x: number[]; y: number[]; z: number[]; v: number[]; label: number[]; donor: number[] };
  regions: Record<string, RegionStat>;
  regionsPooled: Record<string, RegionStat>;
  cellTypes: { ensembl?: string; nCPM?: Record<string, number> };
  protein: ProteinInfo;
}

export interface GeneIndex {
  genes: { symbol: string; name: string | null; uniprot: string | null }[];
}

export interface CellTypeHomes {
  homes: Record<string, string[]>;
  approximate: string[];
  source: string;
}
