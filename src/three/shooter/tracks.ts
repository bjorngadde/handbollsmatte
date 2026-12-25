/** A key row: [time, x, y, ...]. */
export type Keys = number[][];
/** Smooth curve through the keys (cubic Hermite, velocity carried through each key, at rest at both ends). */
export function curve(t: number, k: Keys, out: number[] = []) {
  const n = k.length, w = k[0].length - 1;
  let i = 0; while (i < n - 2 && t >= k[i + 1][0]) i++;
  const a = k[i], b = k[i + 1], h = b[0] - a[0], u = Math.min(1, Math.max(0, (t - a[0]) / h)), u2 = u * u, u3 = u2 * u;
  const slope = (m: number, j: number) => (m <= 0 || m >= n - 1 ? 0 : (k[m + 1][j] - k[m - 1][j]) / (k[m + 1][0] - k[m - 1][0]));
  for (let j = 0; j < w; j++) out[j] = (2 * u3 - 3 * u2 + 1) * a[j + 1] + (u3 - 2 * u2 + u) * h * slope(i, j + 1) + (3 * u2 - 2 * u3) * b[j + 1] + (u3 - u2) * h * slope(i + 1, j + 1);
  return out;
}
