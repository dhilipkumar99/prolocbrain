import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { Atlas, Volume } from '../src/core/atlas';
import type { AtlasManifest } from '../src/core/types';

export const DATA = resolve(__dirname, '../public/data');
export const hasData = existsSync(resolve(DATA, 'brain/atlas.json'));

export function readGz(path: string): ArrayBuffer {
  const b = gunzipSync(readFileSync(resolve(DATA, path)));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

export function loadAtlasFromDisk(): Atlas {
  const m = JSON.parse(readFileSync(resolve(DATA, 'brain/atlas.json'), 'utf8')) as AtlasManifest;
  const vol = (f: string) => new Volume(new Uint8Array(readGz(`brain/${f}`)), m.volume.shape, m.volume.affine);
  return new Atlas(m, vol(m.volume.file), vol(m.volume.depth), vol(m.volume.sulc));
}
