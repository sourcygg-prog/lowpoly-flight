export const DEG = Math.PI / 180;
export const G = 9.80665;
export const MS_TO_KT = 1.943844;
export const M_TO_FT = 3.28084;
export const MS_TO_FPM = 196.8504;
export const M_TO_NM = 1 / 1852;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Move `cur` toward `target` by at most `rate * dt`. */
export function approach(cur: number, target: number, rate: number, dt: number): number {
  const d = target - cur;
  const s = rate * dt;
  return Math.abs(d) <= s ? target : cur + Math.sign(d) * s;
}

/** Frame-rate independent exponential smoothing factor. */
export const damp = (lambda: number, dt: number): number => 1 - Math.exp(-lambda * dt);

export const wrap360 = (d: number): number => ((d % 360) + 360) % 360;

/** Linear interpolation inside a 0/15/30 deg flap table. */
export function flapTable(table: readonly [number, number, number], flapDeg: number): number {
  const f = clamp(flapDeg, 0, 30) / 15;
  const i = Math.min(1, Math.floor(f));
  return lerp(table[i], table[i + 1], f - i);
}

export interface AtmosphereSample {
  rho: number;
  speedOfSound: number;
}

/** International Standard Atmosphere (troposphere + lower stratosphere). */
export function isa(altitude: number, out: AtmosphereSample): AtmosphereSample {
  const h = clamp(altitude, -500, 20000);
  if (h < 11000) {
    const T = 288.15 - 0.0065 * h;
    out.rho = 1.225 * Math.pow(T / 288.15, 4.2559);
    out.speedOfSound = Math.sqrt(1.4 * 287.05 * T);
  } else {
    out.rho = 0.3639 * Math.exp(-(h - 11000) / 6341.6);
    out.speedOfSound = 295.07;
  }
  return out;
}

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
