import * as THREE from 'three';

/**
 * Structural parts of an aircraft for damage and break-up.
 *
 * Body frame (three.js, as exported from Blender): x right, y up, z aft (nose at -z).
 * At load time every triangle of the model is assigned to the first part whose `test`
 * accepts its centroid (named animated nodes go to the part listing them), so the very
 * same vertex buffers are reused for the separated pieces: no extra geometry, no copies.
 */

export type PartRole = 'core' | 'body' | 'wing' | 'stab' | 'fin' | 'engine' | 'gear';

export interface Anchors {
  /** fan / engine front centres, body frame, by node name */
  nodes: Map<string, THREE.Vector3>;
}

export interface PartDef {
  id: string;
  /** short HUD label */
  label: string;
  role: PartRole;
  /** -1 left, 0 centre, 1 right */
  side: -1 | 0 | 1;
  test?: (x: number, y: number, z: number, a: Anchors) => boolean;
  nodes?: string[];
  /** share of the wing lift this part carries */
  lift?: number;
  /** share of the thrust this part produces */
  thrust?: number;
  /** impact severity (m/s) the part survives */
  strength: number;
  /** losing this part also loses the listed one (outer wing hangs on the inner wing, ...) */
  carries?: string[];
}

const near = (a: Anchors, node: string, x: number, y: number, z: number, r: number, len: number): boolean => {
  const p = a.nodes.get(node);
  if (!p) return false;
  return Math.abs(x - p.x) < r && Math.abs(y - p.y) < r && z > p.z - 1.2 && z < p.z + len;
};

export const PART_DEFS: Record<string, PartDef[]> = {
  f15e: [
    { id: 'gear_front', label: 'NOSE GEAR', role: 'gear', side: 0, nodes: ['gear_front'], strength: 99 },
    { id: 'gear_main_l', label: 'L MAIN GEAR', role: 'gear', side: -1, nodes: ['gear_main_l'], strength: 99 },
    { id: 'gear_main_r', label: 'R MAIN GEAR', role: 'gear', side: 1, nodes: ['gear_main_r'], strength: 99 },
    { id: 'stab_l', label: 'L STAB', role: 'stab', side: -1, nodes: ['elevator_l'], strength: 7 },
    { id: 'stab_r', label: 'R STAB', role: 'stab', side: 1, nodes: ['elevator_r'], strength: 7 },
    { id: 'fin_l', label: 'L FIN', role: 'fin', side: -1, nodes: ['rudder_l'], strength: 7, test: (x, y, z) => x < 0 && y > 0.85 && z > 2.6 },
    { id: 'fin_r', label: 'R FIN', role: 'fin', side: 1, nodes: ['rudder_r'], strength: 7, test: (x, y, z) => x > 0 && y > 0.85 && z > 2.6 },
    { id: 'wing_l', label: 'L WING', role: 'wing', side: -1, nodes: ['aileron_l', 'flap_l'], lift: 0.42, strength: 9,
      test: (x, _y, z) => x < -2.3 && z < 4.6 },
    { id: 'wing_r', label: 'R WING', role: 'wing', side: 1, nodes: ['aileron_r', 'flap_r'], lift: 0.42, strength: 9,
      test: (x, _y, z) => x > 2.3 && z < 4.6 },
    { id: 'nose', label: 'NOSE', role: 'body', side: 0, strength: 6, test: (_x, _y, z) => z < -4.6 },
    { id: 'tail', label: 'TAIL', role: 'body', side: 0, nodes: ['afterburner_l', 'afterburner_r'], thrust: 1, strength: 7,
      test: (_x, _y, z) => z > 3.0, carries: ['fin_l', 'fin_r', 'stab_l', 'stab_r'] },
    { id: 'fuselage', label: 'FUSELAGE', role: 'core', side: 0, lift: 0.16, strength: 7 },
  ],
  a320: [
    { id: 'gear_front', label: 'NOSE GEAR', role: 'gear', side: 0, nodes: ['gear_front'], strength: 99 },
    { id: 'gear_main_l', label: 'L MAIN GEAR', role: 'gear', side: -1, nodes: ['gear_main_l'], strength: 99 },
    { id: 'gear_main_r', label: 'R MAIN GEAR', role: 'gear', side: 1, nodes: ['gear_main_r'], strength: 99 },
    { id: 'eng_1', label: 'ENG 1', role: 'engine', side: -1, nodes: ['fan_1'], thrust: 0.5, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_1', x, y, z, 1.2, 6) },
    { id: 'eng_2', label: 'ENG 2', role: 'engine', side: 1, nodes: ['fan_2'], thrust: 0.5, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_2', x, y, z, 1.2, 6) },
    { id: 'stab_l', label: 'L STAB', role: 'stab', side: -1, nodes: ['elevator_l'], strength: 6,
      test: (x, y, z) => z > 13.5 && x < -0.9 && y < 2.0 },
    { id: 'stab_r', label: 'R STAB', role: 'stab', side: 1, nodes: ['elevator_r'], strength: 6,
      test: (x, y, z) => z > 13.5 && x > 0.9 && y < 2.0 },
    { id: 'fin', label: 'FIN', role: 'fin', side: 0, nodes: ['rudder'], strength: 6,
      test: (x, y, z) => z > 8 && y > 1.95 && Math.abs(x) < 0.9 },
    { id: 'wing_l_out', label: 'L OUTER WING', role: 'wing', side: -1, nodes: ['aileron_l'], lift: 0.16, strength: 7,
      test: (x) => x < -10.8 },
    { id: 'wing_r_out', label: 'R OUTER WING', role: 'wing', side: 1, nodes: ['aileron_r'], lift: 0.16, strength: 7,
      test: (x) => x > 10.8 },
    { id: 'wing_l_in', label: 'L WING', role: 'wing', side: -1, nodes: ['flap_l'], lift: 0.29, strength: 8,
      test: (x, _y, z) => x < -2.35 && z < 8, carries: ['wing_l_out', 'eng_1'] },
    { id: 'wing_r_in', label: 'R WING', role: 'wing', side: 1, nodes: ['flap_r'], lift: 0.29, strength: 8,
      test: (x, _y, z) => x > 2.35 && z < 8, carries: ['wing_r_out', 'eng_2'] },
    { id: 'fuse_front', label: 'FWD FUSELAGE', role: 'body', side: 0, strength: 6, test: (_x, _y, z) => z < -8 },
    { id: 'fuse_aft', label: 'AFT FUSELAGE', role: 'body', side: 0, strength: 6, test: (_x, _y, z) => z > 8,
      carries: ['fin', 'stab_l', 'stab_r'] },
    { id: 'fuselage', label: 'FUSELAGE', role: 'core', side: 0, lift: 0.1, strength: 6 },
  ],
  b747: [
    { id: 'gear_front', label: 'NOSE GEAR', role: 'gear', side: 0, nodes: ['gear_front'], strength: 99 },
    { id: 'gear_main_l', label: 'L MAIN GEAR', role: 'gear', side: -1, nodes: ['gear_main_l'], strength: 99 },
    { id: 'gear_main_r', label: 'R MAIN GEAR', role: 'gear', side: 1, nodes: ['gear_main_r'], strength: 99 },
    { id: 'eng_1', label: 'ENG 1', role: 'engine', side: -1, nodes: ['fan_1'], thrust: 0.25, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_1', x, y, z, 1.75, 10) },
    { id: 'eng_2', label: 'ENG 2', role: 'engine', side: -1, nodes: ['fan_2'], thrust: 0.25, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_2', x, y, z, 1.75, 10) },
    { id: 'eng_3', label: 'ENG 3', role: 'engine', side: 1, nodes: ['fan_3'], thrust: 0.25, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_3', x, y, z, 1.75, 10) },
    { id: 'eng_4', label: 'ENG 4', role: 'engine', side: 1, nodes: ['fan_4'], thrust: 0.25, strength: 6,
      test: (x, y, z, a) => near(a, 'fan_4', x, y, z, 1.75, 10) },
    { id: 'stab_l', label: 'L STAB', role: 'stab', side: -1, nodes: ['elevator_l'], strength: 6,
      test: (x, y, z) => z > 25 && x < -1.4 && y < 4.5 },
    { id: 'stab_r', label: 'R STAB', role: 'stab', side: 1, nodes: ['elevator_r'], strength: 6,
      test: (x, y, z) => z > 25 && x > 1.4 && y < 4.5 },
    { id: 'fin', label: 'FIN', role: 'fin', side: 0, nodes: ['rudder'], strength: 6,
      test: (x, y, z) => z > 19 && y > 3.2 && Math.abs(x) < 1.6 },
    { id: 'wing_l_out', label: 'L OUTER WING', role: 'wing', side: -1, nodes: ['aileron_l'], lift: 0.13, strength: 7,
      test: (x) => x < -21.6 },
    { id: 'wing_r_out', label: 'R OUTER WING', role: 'wing', side: 1, nodes: ['aileron_r'], lift: 0.13, strength: 7,
      test: (x) => x > 21.6 },
    { id: 'wing_l_in', label: 'L WING', role: 'wing', side: -1, nodes: ['flap_l'], lift: 0.31, strength: 8,
      test: (x, _y, z) => x < -3.4 && z < 24, carries: ['wing_l_out', 'eng_1', 'eng_2'] },
    { id: 'wing_r_in', label: 'R WING', role: 'wing', side: 1, nodes: ['flap_r'], lift: 0.31, strength: 8,
      test: (x, _y, z) => x > 3.4 && z < 24, carries: ['wing_r_out', 'eng_3', 'eng_4'] },
    { id: 'fuse_front', label: 'FWD FUSELAGE', role: 'body', side: 0, strength: 6, test: (_x, _y, z) => z < -10 },
    { id: 'fuse_aft', label: 'AFT FUSELAGE', role: 'body', side: 0, strength: 6, test: (_x, _y, z) => z > 14,
      carries: ['fin', 'stab_l', 'stab_r'] },
    { id: 'fuselage', label: 'FUSELAGE', role: 'core', side: 0, lift: 0.12, strength: 6 },
  ],
};

/** What the physics needs to know about a part (no rendering objects). */
export interface PartCollider {
  id: string;
  label: string;
  role: PartRole;
  side: -1 | 0 | 1;
  strength: number;
  lift: number;
  thrust: number;
  /** contact points, body frame */
  hull: THREE.Vector3[];
  /** centroid, body frame */
  center: THREE.Vector3;
  carries: string[];
  /** approximate mass share, from its bounding volume */
  mass: number;
}

/**
 * Contact points for a part: extreme vertices in four slices along its longest
 * horizontal axis (lowest, leftmost/rightmost or front/back, highest), deduplicated.
 */
export function hullPoints(pts: THREE.Vector3[], maxPoints = 18): THREE.Vector3[] {
  if (pts.length === 0) return [];
  const box = new THREE.Box3().setFromPoints(pts);
  const size = box.getSize(new THREE.Vector3());
  const alongX = size.x >= size.z;
  const lo = alongX ? box.min.x : box.min.z;
  const span = Math.max(alongX ? size.x : size.z, 1e-3);
  const slices = 4;
  const picks: THREE.Vector3[] = [];
  const ext = (sel: THREE.Vector3[], key: (p: THREE.Vector3) => number) => {
    let best = sel[0];
    let bv = key(best);
    for (const p of sel) {
      const v = key(p);
      if (v < bv) {
        bv = v;
        best = p;
      }
    }
    return best;
  };
  for (let s = 0; s < slices; s += 1) {
    const a = lo + (span * s) / slices;
    const b = lo + (span * (s + 1)) / slices;
    const sel = pts.filter((p) => {
      const v = alongX ? p.x : p.z;
      return v >= a - 1e-6 && v <= b + 1e-6;
    });
    if (!sel.length) continue;
    picks.push(ext(sel, (p) => p.y));
    picks.push(ext(sel, (p) => -p.y));
    picks.push(ext(sel, (p) => (alongX ? p.z : p.x)));
    picks.push(ext(sel, (p) => -(alongX ? p.z : p.x)));
  }
  for (const k of [(p: THREE.Vector3) => p.x, (p: THREE.Vector3) => -p.x, (p: THREE.Vector3) => p.z, (p: THREE.Vector3) => -p.z]) {
    picks.push(ext(pts, k));
  }
  const out: THREE.Vector3[] = [];
  const minD2 = Math.max(0.25, (span / 12) ** 2);
  for (const p of picks) {
    if (out.every((q) => q.distanceToSquared(p) > minD2)) out.push(p.clone());
    if (out.length >= maxPoints) break;
  }
  return out;
}

/** Collider list derived from crash probes, for headless tests without a model. */
export function collidersFromProbes(probes: { name: string; p: [number, number, number] }[], kind: string): PartCollider[] {
  const role = (n: string): PartRole => (n.includes('WING') ? 'wing' : n.startsWith('ENG') ? 'engine' : 'core');
  return probes.map((pr) => {
    const side: -1 | 0 | 1 = pr.p[0] < -0.5 ? -1 : pr.p[0] > 0.5 ? 1 : 0;
    const r = role(pr.name);
    return {
      id: pr.name.toLowerCase().replace(' ', '_'),
      label: pr.name,
      role: r,
      side,
      strength: r === 'wing' ? 8 : r === 'engine' ? 6 : kind === 'b747' ? 6 : 7,
      lift: r === 'wing' ? 0.42 : 0,
      thrust: r === 'engine' ? 0.25 : 0,
      hull: [new THREE.Vector3(...pr.p)],
      center: new THREE.Vector3(...pr.p),
      carries: [],
      mass: r === 'core' ? 0.3 : 0.1,
    };
  });
}
