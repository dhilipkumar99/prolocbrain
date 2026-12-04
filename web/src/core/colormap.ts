/** Small, dependency-free colour utilities (linear-sRGB-agnostic: values are display sRGB 0..1). */

export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex([r, g, b]: RGB): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

interface Stop { t: number; c: RGB }

export class Colormap {
  private readonly stops: Stop[];
  constructor(stops: [number, string][]) {
    this.stops = stops.map(([t, hex]) => ({ t, c: hexToRgb(hex) })).sort((a, b) => a.t - b.t);
  }

  /** t in [0, 1] (clamped). Writes into `out` to avoid allocation in hot loops. */
  at(t: number, out: RGB = [0, 0, 0]): RGB {
    const s = this.stops;
    if (!(t > s[0].t)) { out[0] = s[0].c[0]; out[1] = s[0].c[1]; out[2] = s[0].c[2]; return out; }
    const last = s[s.length - 1];
    if (t >= last.t) { out[0] = last.c[0]; out[1] = last.c[1]; out[2] = last.c[2]; return out; }
    let i = 1;
    while (s[i].t < t) i += 1;
    const a = s[i - 1];
    const b = s[i];
    const f = (t - a.t) / (b.t - a.t);
    out[0] = a.c[0] + (b.c[0] - a.c[0]) * f;
    out[1] = a.c[1] + (b.c[1] - a.c[1]) * f;
    out[2] = a.c[2] + (b.c[2] - a.c[2]) * f;
    return out;
  }

  css(n = 9): string {
    const parts = Array.from({ length: n }, (_, i) => rgbToHex(this.at(i / (n - 1))));
    return `linear-gradient(90deg, ${parts.join(', ')})`;
  }
}

/** Diverging map for within-donor z-scores: blue (low) - light grey (0) - orange/red (high). */
export const DIVERGING = new Colormap([
  [0, '#1f4fbf'],
  [0.25, '#5f8fe8'],
  [0.5, '#cfd4dc'],
  [0.75, '#f59a4f'],
  [1, '#d7301f'],
]);

/** Map a z-score to [0,1] for a symmetric range of +-limit. */
export function zToUnit(z: number, limit: number): number {
  return 0.5 + Math.max(-1, Math.min(1, z / limit)) / 2;
}
