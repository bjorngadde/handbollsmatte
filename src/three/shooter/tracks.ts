import { smooth } from '../keeper/math';

/** A timing curve: smooth interpolation through [time, value] keys. */
export type Keys = [number, number][];
export function track(t: number, k: Keys): number {
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) if (t < k[i][0]) { const [t0, v0] = k[i - 1], [t1, v1] = k[i]; return v0 + (v1 - v0) * smooth((t - t0) / (t1 - t0)); }
  return k[k.length - 1][1];
}
/** a 3-vector track: [t, x, y, z] keys */
export type Keys3 = number[][];
export function track3(t: number, k: Keys3, out: number[]) {
  if (t <= k[0][0]) { out[0] = k[0][1]; out[1] = k[0][2]; out[2] = k[0][3]; return out; }
  for (let i = 1; i < k.length; i++) if (t < k[i][0]) {
    const a = k[i - 1], b = k[i], u = smooth((t - a[0]) / (b[0] - a[0]));
    for (let j = 0; j < 3; j++) out[j] = a[j + 1] + (b[j + 1] - a[j + 1]) * u; return out;
  }
  const l = k[k.length - 1]; out[0] = l[1]; out[1] = l[2]; out[2] = l[3]; return out;
}
