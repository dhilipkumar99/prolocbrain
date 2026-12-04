import { Atlas, Volume } from './atlas';
import { decodeMesh, fetchBinary, type DecodedMesh } from './binio';
import type { AtlasManifest, CellTypeHomes, GeneData, GeneIndex, MeshEntry } from './types';

const BASE = `${import.meta.env.BASE_URL}data/`;

async function json<T>(path: string): Promise<T> {
  const res = await fetch(BASE + path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export async function loadAtlas(): Promise<Atlas> {
  const manifest = await json<AtlasManifest>('brain/atlas.json');
  const v = manifest.volume;
  const [labels, depth, sulc] = await Promise.all(
    [v.file, v.depth, v.sulc].map((f) => fetchBinary(`${BASE}brain/${f}`)),
  );
  const vol = (buf: ArrayBuffer) => new Volume(new Uint8Array(buf), v.shape, v.affine);
  return new Atlas(manifest, vol(labels), vol(depth), vol(sulc));
}

export async function loadMeshes(
  entries: MeshEntry[],
  onProgress: (done: number, total: number) => void,
): Promise<Map<string, DecodedMesh>> {
  const out = new Map<string, DecodedMesh>();
  const total = entries.reduce((a, e) => a + e.bytes, 0);
  let done = 0;
  // Surfaces first (largest, most visible), a few requests in flight at once.
  const queue = [...entries].sort((a, b) => b.bytes - a.bytes);
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      out.set(e.id, decodeMesh(await fetchBinary(`${BASE}brain/${e.file}`)));
      done += e.bytes;
      onProgress(done, total);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
}

export const loadGeneIndex = () => json<GeneIndex>('genes/index.json');
export const loadGene = (symbol: string) => json<GeneData>(`genes/${encodeURIComponent(symbol)}.json`);
export const loadCellTypeHomes = () => json<CellTypeHomes>('celltypes.json');
