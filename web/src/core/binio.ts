/**
 * Decoders for the pipeline's binary formats (see pipeline/prolocbrain_pipeline/binio.py).
 */

export interface DecodedMesh {
  positions: Float32Array; // MNI mm, xyz interleaved
  labels: Uint8Array; // atlas label per vertex
  indices: Uint32Array;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
}

const MAGIC = 0x314d4c50; // "PLM1" little-endian
const QMAX = 65535;

export function isGzip(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  return b.length === 2 && b[0] === 0x1f && b[1] === 0x8b;
}

/** gunzip if needed: some static hosts already strip the gzip layer via Content-Encoding. */
export async function maybeGunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!isGzip(buf)) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export async function fetchBinary(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return maybeGunzip(await res.arrayBuffer());
}

export function decodeMesh(buf: ArrayBuffer): DecodedMesh {
  const view = new DataView(buf);
  if (view.getUint32(0, true) !== MAGIC) throw new Error('not a PLM1 mesh');
  const nv = view.getUint32(4, true);
  const nt = view.getUint32(8, true);
  const lo: [number, number, number] = [view.getFloat32(12, true), view.getFloat32(16, true), view.getFloat32(20, true)];
  const hi: [number, number, number] = [view.getFloat32(24, true), view.getFloat32(28, true), view.getFloat32(32, true)];
  let off = 36;
  const q = new Uint16Array(buf, off, nv * 3); // offset 36 is 2-aligned
  off += nv * 6;
  const labels = new Uint8Array(buf, off, nv);
  off += nv;
  off += (4 - (off % 4)) % 4;
  const indices = new Uint32Array(buf, off, nt * 3);
  if (off + nt * 12 !== buf.byteLength) throw new Error('mesh length mismatch');

  const positions = new Float32Array(nv * 3);
  const scale = [0, 1, 2].map((d) => (hi[d] - lo[d]) / QMAX);
  for (let i = 0; i < nv * 3; i += 3) {
    positions[i] = lo[0] + q[i] * scale[0];
    positions[i + 1] = lo[1] + q[i + 1] * scale[1];
    positions[i + 2] = lo[2] + q[i + 2] * scale[2];
  }
  return { positions, labels: labels.slice(), indices: indices.slice(), bboxMin: lo, bboxMax: hi };
}
