import * as THREE from 'three';
import { OBB } from 'three/examples/jsm/math/OBB.js';
import type { AircraftModel, ModelPart } from './Aircraft';

/**
 * Mid-air collisions between aircraft.
 *
 * Every structural part carries its bounding box in the body frame. A test transforms
 * the boxes of both aircraft into world space and runs the separating-axis test on all
 * part pairs whose bounding spheres touch. Only parts still attached take part; landing
 * gear only while extended. The caller decides when it runs (both aircraft airborne).
 */

export interface Body {
  model: AircraftModel;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  gearDown: boolean;
  /** parts already gone */
  lost: (id: string) => boolean;
}

export interface Hit {
  mine: ModelPart;
  theirs: ModelPart;
  point: THREE.Vector3;
  relSpeed: number;
}

interface PartBox {
  part: ModelPart;
  local: OBB;
  world: OBB;
  r: number;
}

const cache = new Map<AircraftModel, PartBox[]>();
const _m = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();

function boxes(model: AircraftModel): PartBox[] {
  let list = cache.get(model);
  if (!list) {
    list = model.parts.map((part) => {
      const local = new OBB().fromBox3(part.bounds);
      return { part, local, world: local.clone(), r: local.halfSize.length() };
    });
    cache.set(model, list);
  }
  return list;
}

function active(b: Body, p: ModelPart): boolean {
  if (p.detached || b.lost(p.def.id)) return false;
  return p.def.role !== 'gear' || b.gearDown;
}

/** Radius of a sphere around the aircraft origin that contains every part box. */
export function reach(model: AircraftModel): number {
  let r = 0;
  for (const b of boxes(model)) r = Math.max(r, b.local.center.length() + b.r);
  return r;
}

function place(b: Body): PartBox[] {
  _m.compose(b.pos, b.quat, _one);
  const list = boxes(b.model);
  for (const pb of list) {
    if (!active(b, pb.part)) continue;
    pb.world.copy(pb.local).applyMatrix4(_m);
  }
  return list;
}

/** Returns the most central contact between two aircraft, or null. */
export function collide(a: Body, b: Body, reachA: number, reachB: number): Hit | null {
  if (a.pos.distanceToSquared(b.pos) > (reachA + reachB) ** 2) return null;
  const la = place(a);
  const lb = place(b);
  let best: Hit | null = null;
  let bestScore = Infinity;
  for (const pa of la) {
    if (!active(a, pa.part)) continue;
    for (const pb of lb) {
      if (!active(b, pb.part)) continue;
      const d = pa.world.center.distanceTo(pb.world.center);
      if (d > pa.r + pb.r || !pa.world.intersectsOBB(pb.world)) continue;
      // the pair that overlaps most relative to its size is the one that takes the blow
      const score = d / (pa.r + pb.r);
      if (score < bestScore) {
        bestScore = score;
        pa.world.clampPoint(pb.world.center, _p);
        pb.world.clampPoint(pa.world.center, _q);
        best = { mine: pa.part, theirs: pb.part, point: _p.clone().lerp(_q, 0.5), relSpeed: a.vel.distanceTo(b.vel) };
      }
    }
  }
  return best;
}
